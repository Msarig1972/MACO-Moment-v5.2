import winston from 'winston';
import { LogLevel } from '../types';

export class Logger {
  private static instance: Logger;
  private winston: winston.Logger;

  private constructor() {
    this.winston = winston.createLogger({
      level: 'debug',
      format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.colorize(),
        winston.format.printf(({ timestamp, level, message, ...meta }) => {
          const metaStr = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : '';
          return `[${timestamp}] [${level}] ${message}${metaStr}`;
        })
      ),
      transports: [
        new winston.transports.Console(),
        new winston.transports.File({ 
          filename: 'logs/error.log', 
          level: 'error',
          maxsize: 10485760, // 10MB
          maxFiles: 5
        }),
        new winston.transports.File({ 
          filename: 'logs/combined.log',
          maxsize: 10485760, // 10MB
          maxFiles: 10
        })
      ],
    });
  }

  public static getInstance(): Logger {
    if (!Logger.instance) {
      Logger.instance = new Logger();
    }
    return Logger.instance;
  }

  public log(level: LogLevel, message: string, meta?: Record<string, any>): void {
    this.winston.log(level, message, meta || {});
  }

  public error(message: string, error?: Error, meta?: Record<string, any>): void {
    this.winston.error(message, {
      ...meta,
      error: error?.message,
      stack: error?.stack
    });
  }

  public warn(message: string, meta?: Record<string, any>): void {
    this.winston.warn(message, meta || {});
  }

  public info(message: string, meta?: Record<string, any>): void {
    this.winston.info(message, meta || {});
  }

  public debug(message: string, meta?: Record<string, any>): void {
    this.winston.debug(message, meta || {});
  }
}
