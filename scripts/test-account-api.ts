#!/usr/bin/env ts-node
/**
 * Test Script: Verify account management API is working
 */

import * as http from 'http';
import * as fs from 'fs-extra';
import * as path from 'path';

const API_BASE = 'http://localhost:9000';

// Helper function to make HTTP requests
function makeRequest(url: string, options: any = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    const reqOptions = {
      hostname: urlObj.hostname,
      port: urlObj.port,
      path: urlObj.pathname + urlObj.search,
      method: options.method || 'GET',
      headers: options.headers || {}
    };
    
    const req = http.request(reqOptions, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const json = data ? JSON.parse(data) : {};
          resolve({ ok: res.statusCode === 200, status: res.statusCode, json });
        } catch {
          resolve({ ok: res.statusCode === 200, status: res.statusCode, text: data });
        }
      });
    });
    
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function testAccountAPI() {
  console.log('🧪 Testing Account Management API\n');
  console.log('=' .repeat(60));
  
  // Test 1: Check server health
  console.log('\n1️⃣ Testing server health...');
  try {
    const response = await makeRequest(`${API_BASE}/health`);
    if (response.ok) {
      console.log('   ✅ Server is healthy:', response.json.status || 'running');
    } else {
      console.log(`   ❌ Server returned: ${response.status}`);
      return;
    }
  } catch (error) {
    console.log('   ❌ Cannot connect to server at port 9000');
    console.log('   ℹ️  Make sure backend is running: npm run production');
    return;
  }
  
  // Test 2: Get existing accounts
  console.log('\n2️⃣ Fetching existing accounts...');
  try {
    const response = await makeRequest(`${API_BASE}/api/accounts`);
    const data = response.json;
    console.log(`   ✅ Found ${data.accounts?.length || 0} accounts`);
    if (data.accounts?.length > 0) {
      console.log('   Accounts:', data.accounts.map((a: any) => a.id).join(', '));
    }
  } catch (error) {
    console.log('   ❌ Failed to fetch accounts:', error);
  }
  
  // Test 3: Create a test account
  console.log('\n3️⃣ Creating test account...');
  const testAccount = {
    id: `test-account-${Date.now()}`,
    exchange: 'binance',
    apiKey: 'test-api-key-12345',
    apiSecret: 'test-api-secret-67890',
    riskProfile: 'default',
    active: true
  };
  
  try {
    const response = await makeRequest(`${API_BASE}/api/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(testAccount)
    });
    
    if (response.ok) {
      const data = response.json;
      console.log('   ✅ Account created successfully');
      console.log('   Response:', JSON.stringify(data, null, 2));
      
      // Test 4: Verify file was written
      console.log('\n4️⃣ Verifying config file...');
      const projectRoot = path.resolve(__dirname, '..');
      const configPath = path.join(projectRoot, 'config', 'accountConfig.json');
      const legacyPath = path.join(projectRoot, 'config', 'accountConfig.json.json');
      
      const newExists = await fs.pathExists(configPath);
      const legacyExists = await fs.pathExists(legacyPath);
      
      if (newExists) {
        console.log('   ✅ New config file exists: accountConfig.json');
        const content = await fs.readJson(configPath);
        const hasTestAccount = content.some((a: any) => a.id === testAccount.id);
        if (hasTestAccount) {
          console.log('   ✅ Test account found in config file');
        } else {
          console.log('   ⚠️  Test account not found in config file');
        }
      }
      
      if (legacyExists) {
        console.log('   ✅ Legacy file maintained: accountConfig.json.json');
      }
      
      // Test 5: Delete test account
      console.log('\n5️⃣ Cleaning up test account...');
      const deleteResponse = await makeRequest(`${API_BASE}/api/accounts/${testAccount.id}`, {
        method: 'DELETE'
      });
      
      if (deleteResponse.ok) {
        console.log('   ✅ Test account deleted');
      } else {
        console.log('   ⚠️  Failed to delete test account');
      }
      
    } else {
      console.log(`   ❌ Server returned: ${response.status}`);
      if (response.json?.error) {
        console.log('   Error:', response.json.error);
      } else if (response.text) {
        console.log('   Response body:', response.text || '(empty)');
      }
    }
  } catch (error) {
    console.log('   ❌ Request failed:', error);
  }
  
  console.log('\n' + '=' .repeat(60));
  console.log('✅ API test complete!');
  console.log('\nℹ️  If all tests passed, account management is working correctly.');
  console.log('ℹ️  You can now use the UI to manage accounts.\n');
}

// Run test
testAccountAPI().catch(error => {
  console.error('Test failed:', error);
  process.exit(1);
});
