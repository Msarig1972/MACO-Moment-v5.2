import ccxt, { Exchange, Market } from 'ccxt';
import WebSocket from 'ws';
import { EventEmitter } from 'events';
import {
  ExchangeConfig,
  OHLCV,
  Timeframe,
  OrderParams,
  WebSocketMessage,
  LogLevel
} from './types';
import { RateLimiter } from './RateLimiter';
import { CandleCache } from './CandleCache';
import { Logger } from './utils/Logger';

interface WebSocketConnection {
  ws: WebSocket;
  url: string;
  subscriptions: Set<string>;
  reconnectAttempts: number;
  lastPing: number;
  isAlive: boolean;
}

interface OCOOrderResult {
  orderId: string;
  stopLossOrderId?: string;
  takeProfitOrderId?: string;
  status: string;
  fills?: any[];
}

export class ExchangeManager extends EventEmitter {
  private exchange: Exchange;
  private config: ExchangeConfig;
  private rateLimiter: RateLimiter;
  private candleCache: CandleCache;
  private logger: Logger;
  private wsConnections: Map<string, WebSocketConnection> = new Map();
  private markets: Map<string, Market> = new Map();
  private isInitialized: boolean = false;
  private readonly MAX_RECONNECT_ATTEMPTS = 5;
  private readonly PING_INTERVAL = 30000; // 30 seconds
  private readonly WS_TIMEOUT = 60000; // 60 seconds
  private pingIntervals: Map<string, NodeJS.Timeout> = new Map();

  /**
   * Normalize incoming symbol strings to CCXT format BASE/QUOTE.
   * Accepts variants like "SOL-USDC", "SOLUSDC", or "SOL/USDC".
   */
  private normalizeSymbol(input: string): string {
    if (!input) return input;
    let s = String(input).trim().toUpperCase();
    // Convert dash to slash
    if (s.includes('-')) s = s.replace('-', '/');
    // Heuristics for common quotes
    if (!s.includes('/')) {
      if (s.endsWith('USDC')) s = `${s.slice(0, -4)}/USDC`;
      else if (s.endsWith('USDT')) s = `${s.slice(0, -4)}/USDT`;
      else if (s.endsWith('BUSD')) s = `${s.slice(0, -4)}/BUSD`;
    }

    // If markets are loaded, prefer exact market symbol
    if (this.exchange && (this.exchange as any).marketsById) {
      // Try to resolve via market lookup
      const symbolNoSlash = s.replace('/', '');
      const marketsById = (this.exchange as any).marketsById as Record<string, Market>;
      if (marketsById[symbolNoSlash]) {
        return marketsById[symbolNoSlash].symbol;
      }
    }
    return s;
  }

  /**
   * Resolve raw market id used by some exchange endpoints (e.g., Binance OCO)
   */
  private marketIdFromSymbol(symbol: string): string {
    const ccxtSymbol = this.normalizeSymbol(symbol);
    const anyEx: any = this.exchange as any;
    if (anyEx && typeof anyEx.marketId === 'function') {
      try { return anyEx.marketId(ccxtSymbol); } catch { /* fallthrough */ }
    }
    return ccxtSymbol.replace('/', '');
  }

  constructor(
    config: ExchangeConfig,
    rateLimiter: RateLimiter,
    candleCache: CandleCache
  ) {
    super();
    this.config = config;
    this.rateLimiter = rateLimiter;
    this.candleCache = candleCache;
    this.logger = Logger.getInstance();

    // Initialize CCXT exchange
    this.exchange = this.initializeExchange();
    
    // Initialize rate limiter for this API key
    this.rateLimiter.initializeApiKey(
      config.apiKey,
      config.exchange
    );
  }

  /**
   * Initialize CCXT exchange instance
   */
  private initializeExchange(): Exchange {
    const ExchangeClass = ccxt[this.config.exchange] as typeof Exchange;
    
    if (!ExchangeClass) {
      throw new Error(`Exchange ${this.config.exchange} not supported`);
    }

    const exchangeConfig: any = {
      apiKey: this.config.apiKey,
      secret: this.config.apiSecret,
      enableRateLimit: false, // We use our own rate limiter
      options: {
        // Use the defaultType from config.options if provided, don't hardcode
        ...this.config.options
      }
    };

    // Add password if required (e.g., KuCoin)
    if (this.config.password) {
      exchangeConfig.password = this.config.password;
    }

    // Set testnet if specified
    if (this.config.testnet) {
      exchangeConfig.urls = this.getTestnetUrls(this.config.exchange);
    }

    const exchange = new ExchangeClass(exchangeConfig);

    // Set specific exchange options
    if (this.config.exchange === 'binance') {
      exchange.options['adjustForTimeDifference'] = true;
      exchange.options['recvWindow'] = 60000;
    }

    return exchange;
  }

  /**
   * Get testnet URLs for different exchanges
   */
  private getTestnetUrls(exchange: string): any {
    const testnetUrls: Record<string, any> = {
      binance: {
        api: {
          spot: 'https://testnet.binance.vision',
          future: 'https://testnet.binancefuture.com'
        }
      },
      bybit: {
        api: {
          public: 'https://api-testnet.bybit.com',
          private: 'https://api-testnet.bybit.com'
        }
      },
      kucoinfutures: {
        api: {
          public: 'https://api-sandbox-futures.kucoin.com',
          private: 'https://api-sandbox-futures.kucoin.com'
        }
      }
    };

    return testnetUrls[exchange] || {};
  }

  /**
   * Initialize the exchange manager
   */
  public async initialize(): Promise<void> {
    if (this.isInitialized) {
      return;
    }

    try {
      // Load markets
      await this.loadMarkets();
      
      // Initialize WebSocket connections (skip if disabled for manual mode)
      if (this.config.enableWebSocket !== false) {
        await this.initializeWebSockets();
      } else {
        this.logger.info(`WebSocket disabled for ${this.config.exchange} (manual sniper mode)`);
      }
      
      this.isInitialized = true;
      this.logger.info(`ExchangeManager initialized for ${this.config.exchange}`);
    } catch (error) {
      this.logger.error('Failed to initialize ExchangeManager', error as Error);
      throw error;
    }
  }

  /**
   * Load markets from exchange
   */
  private async loadMarkets(): Promise<void> {
    const markets = await this.rateLimiter.executeRequest(
      this.config.apiKey,
      async () => this.exchange.loadMarkets()
    );

    Object.entries(markets).forEach(([symbol, market]) => {
      this.markets.set(symbol, market as Market);
    });

    this.logger.info(`Loaded ${this.markets.size} markets from ${this.config.exchange}`);
  }

  /**
   * Initialize WebSocket connections
   */
  private async initializeWebSockets(): Promise<void> {
    const wsUrls = this.getWebSocketUrls();
    
    for (const [name, url] of Object.entries(wsUrls)) {
      await this.connectWebSocket(name, url);
    }
  }

  /**
   * Get WebSocket URLs for different exchanges
   */
  private getWebSocketUrls(): Record<string, string> {
    const urls: Record<string, Record<string, string>> = {
      binance: {
        spot: 'wss://stream.binance.com:9443/ws',
        future: 'wss://fstream.binance.com/ws'
      },
      bybit: {
        public: 'wss://stream.bybit.com/v5/public/spot',
        future: 'wss://stream.bybit.com/v5/public/linear'
      },
      kucoinfutures: {
        public: 'wss://ws-api-futures.kucoin.com/endpoint'
      }
    };

    return urls[this.config.exchange] || {};
  }

  /**
   * Connect to WebSocket
   */
  private async connectWebSocket(name: string, url: string): Promise<void> {
    try {
      const ws = new WebSocket(url);
      const connection: WebSocketConnection = {
        ws,
        url,
        subscriptions: new Set(),
        reconnectAttempts: 0,
        lastPing: Date.now(),
        isAlive: true
      };

      // Set up event handlers
      ws.on('open', () => this.handleWebSocketOpen(name, connection));
      ws.on('message', (data) => this.handleWebSocketMessage(name, data));
      ws.on('error', (error) => this.handleWebSocketError(name, error));
      ws.on('close', () => this.handleWebSocketClose(name, connection));
      ws.on('pong', () => {
        connection.isAlive = true;
        connection.lastPing = Date.now();
      });

      this.wsConnections.set(name, connection);
      
      // Start ping interval
      this.startPingInterval(name, connection);
      
    } catch (error) {
      this.logger.error(`Failed to connect WebSocket ${name}`, error as Error);
      throw error;
    }
  }

  /**
   * Start ping interval for WebSocket
   */
  private startPingInterval(name: string, connection: WebSocketConnection): void {
    const interval = setInterval(() => {
      // Check if WebSocket is open before pinging (readyState 1 = OPEN)
      if (!connection.ws || connection.ws.readyState !== 1) {
        return; // Skip ping if not connected yet
      }
      
      if (!connection.isAlive) {
        this.logger.warn(`WebSocket ${name} is not responding to pings`);
        clearInterval(interval);
        this.reconnectWebSocket(name, connection);
        return;
      }

      connection.isAlive = false;
      connection.ws.ping();
    }, this.PING_INTERVAL);

    this.pingIntervals.set(name, interval);
  }

  /**
   * Handle WebSocket open event
   */
  private handleWebSocketOpen(name: string, connection: WebSocketConnection): void {
    this.logger.info(`WebSocket ${name} connected`);
    connection.reconnectAttempts = 0;
    
    // Resubscribe to previous subscriptions
    if (connection.subscriptions.size > 0) {
      const subscriptions = Array.from(connection.subscriptions);
      connection.subscriptions.clear();
      
      subscriptions.forEach(sub => {
        this.subscribeToWebSocketChannel(name, sub);
      });
    }
    
    this.emit('wsConnected', { name, url: connection.url });
  }

  /**
   * Handle WebSocket message
   */
  private handleWebSocketMessage(name: string, data: WebSocket.Data): void {
    try {
      const message = JSON.parse(data.toString());
      
      // Parse message based on exchange format
      const parsed = this.parseWebSocketMessage(message);
      if (parsed) {
        this.emit('wsMessage', parsed);
        
        // Update cache if it's OHLCV data
        if (parsed.type === 'ohlcv' && parsed.data) {
          this.updateCandleCache(parsed.symbol, parsed.data);
        }
      }
    } catch (error) {
      this.logger.error(`Error parsing WebSocket message from ${name}`, error as Error);
    }
  }

  /**
   * Handle WebSocket error
   */
  private handleWebSocketError(name: string, error: Error): void {
    this.logger.error(`WebSocket ${name} error`, error);
    this.emit('wsError', { name, error });
  }

  /**
   * Handle WebSocket close
   */
  private handleWebSocketClose(name: string, connection: WebSocketConnection): void {
    this.logger.warn(`WebSocket ${name} disconnected`);
    
    // Clear ping interval
    const interval = this.pingIntervals.get(name);
    if (interval) {
      clearInterval(interval);
      this.pingIntervals.delete(name);
    }
    
    // Attempt reconnection
    this.reconnectWebSocket(name, connection);
  }

  /**
   * Reconnect WebSocket
   */
  private async reconnectWebSocket(name: string, connection: WebSocketConnection): Promise<void> {
    if (connection.reconnectAttempts >= this.MAX_RECONNECT_ATTEMPTS) {
      this.logger.error(`Max reconnection attempts reached for WebSocket ${name}`);
      this.emit('wsReconnectFailed', { name });
      return;
    }

    connection.reconnectAttempts++;
    const delay = Math.min(1000 * Math.pow(2, connection.reconnectAttempts), 30000);
    
    this.logger.info(`Reconnecting WebSocket ${name} in ${delay}ms (attempt ${connection.reconnectAttempts})`);
    
    setTimeout(() => {
      this.connectWebSocket(name, connection.url);
    }, delay);
  }

  /**
   * Parse WebSocket message based on exchange format
   */
  private parseWebSocketMessage(message: any): WebSocketMessage | null {
    // Implementation depends on exchange format
    // This is a simplified version
    if (this.config.exchange === 'binance') {
      if (message.e === 'kline') {
        return {
          type: 'ohlcv',
          symbol: message.s,
          data: {
            timestamp: message.k.t,
            open: parseFloat(message.k.o),
            high: parseFloat(message.k.h),
            low: parseFloat(message.k.l),
            close: parseFloat(message.k.c),
            volume: parseFloat(message.k.v)
          },
          timestamp: Date.now()
        };
      }
    }
    
    return null;
  }

  /**
   * Subscribe to WebSocket channel
   */
  public subscribeToWebSocketChannel(name: string, channel: string): void {
    const connection = this.wsConnections.get(name);
    if (!connection) {
      this.logger.error(`WebSocket connection ${name} not found`);
      return;
    }

    if (connection.ws.readyState !== WebSocket.OPEN) {
      this.logger.warn(`WebSocket ${name} not ready, queuing subscription`);
      connection.subscriptions.add(channel);
      return;
    }

    // Send subscription message based on exchange format
    const subscribeMessage = this.getSubscriptionMessage(channel);
    connection.ws.send(JSON.stringify(subscribeMessage));
    connection.subscriptions.add(channel);
    
    this.logger.debug(`Subscribed to ${channel} on WebSocket ${name}`);
  }

  /**
   * Get subscription message format for exchange
   */
  private getSubscriptionMessage(channel: string): any {
    if (this.config.exchange === 'binance') {
      return {
        method: 'SUBSCRIBE',
        params: [channel],
        id: Date.now()
      };
    }
    
    // Add other exchange formats as needed
    return {};
  }

  /**
   * Fetch OHLCV data
   */
  public async fetchOHLCV(
    symbol: string,
    timeframe: Timeframe,
    since?: number,
    limit?: number
  ): Promise<OHLCV[]> {
    const normSymbol = this.normalizeSymbol(symbol);
    // Check cache first
    const cached = await this.candleCache.get(
      this.config.exchange,
      normSymbol,
      timeframe,
      since
    );

    if (cached && cached.length > 0) {
      return cached;
    }

    // Fetch from exchange via REST
    try {
      const ohlcv = await this.rateLimiter.executeRequest(
        this.config.apiKey,
        async () => this.exchange.fetchOHLCV(normSymbol, timeframe, since, limit)
      );

      const parsed: OHLCV[] = ohlcv.map((candle: any) => ({
        timestamp: Number(candle[0]),
        open: Number(candle[1]),
        high: Number(candle[2]),
        low: Number(candle[3]),
        close: Number(candle[4]),
        volume: Number(candle[5])
      }));

      // Update cache
      await this.candleCache.set(
        this.config.exchange,
        normSymbol,
        timeframe,
        parsed
      );

      return parsed;
    } catch (error) {
      this.logger.error(`Error fetching OHLCV for ${normSymbol}`, error as Error);
      
      // If REST fails, return cached data if available
      if (cached) {
        this.logger.warn('Using stale cached data due to REST API failure');
        return cached;
      }
      
      throw error;
    }
  }

  /**
   * Fetch 24h ticker data
   */
  public async fetch24hTicker(symbol: string): Promise<any> {
    return this.rateLimiter.executeRequest(
      this.config.apiKey,
      async () => this.exchange.fetchTicker(symbol)
    );
  }

  /**
   * Fetch all 24h tickers
   */
  public async fetchAll24hTickers(): Promise<Record<string, any>> {
    return this.rateLimiter.executeRequest(
      this.config.apiKey,
      async () => this.exchange.fetchTickers()
    );
  }

  /**
   * Place OCO order
   */
  public async placeOCOOrder(params: OrderParams): Promise<OCOOrderResult> {
    const { symbol, side, amount, price, stopLoss, takeProfit } = params;

    if (!stopLoss || !takeProfit) {
      throw new Error('OCO orders require both stopLoss and takeProfit');
    }

    try {
      // Different exchanges have different OCO implementations
      if (this.config.exchange === 'binance') {
        return await this.placeBinanceOCOOrder(params);
      } else {
        // Fallback: Place multiple orders manually
        return await this.placeManualOCOOrder(params);
      }
    } catch (error) {
      this.logger.error('Error placing OCO order', error as Error);
      throw error;
    }
  }

  /**
   * Place Binance-specific OCO order
   */
  private async placeBinanceOCOOrder(params: OrderParams): Promise<OCOOrderResult> {
    const { symbol, side, amount, price, stopLoss, takeProfit } = params;

    const orderParams = {
      symbol: this.marketIdFromSymbol(symbol),
      side: side.toUpperCase(),
      quantity: amount,
      price: price,
      stopPrice: stopLoss,
      stopLimitPrice: stopLoss! * 0.995, // Slightly below stop price
      stopLimitTimeInForce: 'GTC',
      listClientOrderId: `OCO_${Date.now()}`
    };

    const result: any = await this.rateLimiter.executeRequest(
      this.config.apiKey,
      async () => (this.exchange as any).privatePostOrderOco(orderParams)
    );

    return {
      orderId: String(result.orderListId),
      stopLossOrderId: String(result.orders.find((o: any) => o.type === 'STOP_LOSS_LIMIT')?.orderId || ''),
      takeProfitOrderId: String(result.orders.find((o: any) => o.type === 'LIMIT_MAKER')?.orderId || ''),
      status: String(result.listOrderStatus || ''),
      fills: result.orderReports
    };
  }

  /**
   * Place manual OCO order (for exchanges without native OCO)
   */
  private async placeManualOCOOrder(params: OrderParams): Promise<OCOOrderResult> {
    const { symbol, side, amount, stopLoss, takeProfit } = params;
    const normSymbol = this.normalizeSymbol(symbol);

    // Place main order
    const mainOrder = await this.rateLimiter.executeRequest(
      this.config.apiKey,
      async () => this.exchange.createOrder(
        normSymbol,
        'market',
        side,
        amount,
        undefined,
        params.params
      )
    );

    // Place stop loss
    const slSide = side === 'buy' ? 'sell' : 'buy';
    const slOrder = await this.rateLimiter.executeRequest(
      this.config.apiKey,
      async () => this.exchange.createOrder(
        normSymbol,
        'stop',
        slSide,
        amount,
        stopLoss,
        { stopPrice: stopLoss, ...params.params }
      )
    );

    // Place take profit
    const tpOrder = await this.rateLimiter.executeRequest(
      this.config.apiKey,
      async () => this.exchange.createOrder(
        normSymbol,
        'limit',
        slSide,
        amount,
        takeProfit,
        params.params
      )
    );

    return {
      orderId: String((mainOrder as any).id || ''),
      stopLossOrderId: String((slOrder as any).id || ''),
      takeProfitOrderId: String((tpOrder as any).id || ''),
      status: String((mainOrder as any).status || ''),
      fills: (mainOrder as any).trades
    };
  }

  /**
   * Place a STOP_MARKET order (reduce-only) for Binance Futures
   * Used as protective stop loss for live trading positions
   * 
   * @param symbol Trading pair (e.g., 'BTC/USDT')
   * @param side 'buy' for closing short, 'sell' for closing long
   * @param amount Position size to close
   * @param stopPrice Price at which the stop triggers
   * @returns Order ID and status
   */
  public async placeStopMarketOrder(
    symbol: string,
    side: 'buy' | 'sell',
    amount: number,
    stopPrice: number
  ): Promise<{ orderId: string; status: string }> {
    const normSymbol = this.normalizeSymbol(symbol);
    
    try {
      const order = await this.rateLimiter.executeRequest(
        this.config.apiKey,
        async () => this.exchange.createOrder(
          normSymbol,
          'STOP_MARKET',
          side,
          amount,
          undefined, // No limit price for STOP_MARKET
          {
            stopPrice: stopPrice,
            reduceOnly: true,
            type: 'STOP_MARKET'
          }
        )
      );
      
      this.logger.info(`STOP_MARKET order placed: ${normSymbol} ${side} ${amount} @ stop ${stopPrice}`);
      
      return {
        orderId: String((order as any).id || (order as any).orderId || ''),
        status: String((order as any).status || 'NEW')
      };
    } catch (error) {
      this.logger.error(`Failed to place STOP_MARKET order for ${normSymbol}`, error as Error);
      throw error;
    }
  }

  /**
   * Cancel and replace a STOP_MARKET order with a new stop price
   * Used to update trailing/ATR-based stops
   * 
   * @param oldOrderId Previous order ID to cancel
   * @param symbol Trading pair
   * @param side 'buy' or 'sell'
   * @param amount Position size
   * @param newStopPrice New stop trigger price
   * @returns New order ID and status
   */
  public async updateStopMarketOrder(
    oldOrderId: string,
    symbol: string,
    side: 'buy' | 'sell',
    amount: number,
    newStopPrice: number
  ): Promise<{ orderId: string; status: string }> {
    const normSymbol = this.normalizeSymbol(symbol);
    
    // First cancel the old order
    try {
      await this.cancelOrder(oldOrderId, normSymbol);
      this.logger.info(`Cancelled old STOP_MARKET order ${oldOrderId}`);
    } catch (cancelError) {
      // Order might already be filled or cancelled - log but continue
      this.logger.warn(`Could not cancel order ${oldOrderId}: ${(cancelError as Error).message}`);
    }
    
    // Place the new order
    return await this.placeStopMarketOrder(normSymbol, side, amount, newStopPrice);
  }

  /**
   * Cancel order
   */
  public async cancelOrder(orderId: string, symbol: string): Promise<any> {
    return this.rateLimiter.executeRequest(
      this.config.apiKey,
      async () => this.exchange.cancelOrder(orderId, symbol)
    );
  }

  /**
   * Cancel all orders
   */
  public async cancelAllOrders(symbol?: string): Promise<any> {
    return this.rateLimiter.executeRequest(
      this.config.apiKey,
      async () => this.exchange.cancelAllOrders(symbol)
    );
  }

  /**
   * Fetch balance
   */
  public async fetchBalance(): Promise<any> {
    return this.rateLimiter.executeRequest(
      this.config.apiKey,
      async () => this.exchange.fetchBalance()
    );
  }

  /**
   * Fetch open orders
   */
  public async fetchOpenOrders(symbol?: string): Promise<any[]> {
    return this.rateLimiter.executeRequest(
      this.config.apiKey,
      async () => this.exchange.fetchOpenOrders(symbol)
    );
  }

  /**
   * Fetch a single order by ID
   */
  public async fetchOrder(orderId: string, symbol: string): Promise<any> {
    return this.rateLimiter.executeRequest(
      this.config.apiKey,
      async () => this.exchange.fetchOrder(orderId, symbol)
    );
  }

  /**
   * Fetch closed orders
   */
  public async fetchClosedOrders(symbol?: string): Promise<any[]> {
    return this.rateLimiter.executeRequest(
      this.config.apiKey,
      async () => this.exchange.fetchClosedOrders(symbol)
    );
  }

  /**
   * Attempt to set leverage for a market (if supported by exchange)
   */
  public async setLeverage(symbol: string, leverage: number): Promise<void> {
    await this.rateLimiter.executeWithRetry(
      this.config.apiKey,
      async () => {
        // Many exchanges support setLeverage; fallback: pass via params on order
        const anyEx: any = this.exchange as any;
        if (typeof anyEx.setLeverage === 'function') {
          // Some exchanges accept (leverage, symbol)
          try {
            await anyEx.setLeverage(leverage, symbol);
          } catch {
            // Some accept (symbol, leverage)
            await anyEx.setLeverage(symbol, leverage);
          }
        }
      }
    );
  }

  /**
   * Update candle cache from WebSocket data
   */
  private async updateCandleCache(symbol: string, candle: OHLCV): Promise<void> {
    // Determine timeframe from symbol or context
    const timeframe = '5m'; // Default, should be determined from context
    
    await this.candleCache.update(
      this.config.exchange,
      symbol,
      timeframe,
      [candle]
    );
  }

  /**
   * Get exchange name
   */
  public getExchangeName(): string {
    return this.config.exchange;
  }

  /**
   * Get the underlying CCXT exchange instance
   */
  public getExchange(): any {
    return this.exchange;
  }

  /**
   * Get available markets
   */
  public async getMarkets(): Promise<any> {
    if (!this.exchange) throw new Error('Exchange not initialized');
    
    await this.rateLimiter.executeWithRetry(
      this.config.apiKey,
      async () => {
        if (!this.exchange) throw new Error('Exchange not initialized');
        await this.exchange.loadMarkets();
      }
    );
    
    return this.exchange.markets;
  }

  /**
   * Fetch all 24h tickers
   */
  public async fetch24hTickers(): Promise<any> {
    if (!this.exchange) throw new Error('Exchange not initialized');
    
    return await this.rateLimiter.executeWithRetry(
      this.config.apiKey,
      async () => {
        if (!this.exchange) throw new Error('Exchange not initialized');
        return await this.exchange.fetchTickers();
      }
    );
  }

  /**
   * Close all connections
   */
  public async close(): Promise<void> {
    // Close WebSocket connections
    for (const [name, connection] of this.wsConnections) {
      connection.ws.close();
      this.logger.info(`Closed WebSocket ${name}`);
    }
    
    // Clear ping intervals
    for (const interval of this.pingIntervals.values()) {
      clearInterval(interval);
    }
    
    // Clear rate limiter
    this.rateLimiter.removeApiKey(this.config.apiKey);
    
    this.isInitialized = false;
    this.logger.info(`ExchangeManager closed for ${this.config.exchange}`);
  }
}
