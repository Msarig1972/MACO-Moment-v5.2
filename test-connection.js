/**
 * Quick test script to verify MACO Moment v5.2 is working
 * Run this after setup to check connections
 */

const http = require('http');

console.log('Testing MACO Moment v5.2 connection...\n');

const options = {
  hostname: 'localhost',
  port: 9000,
  path: '/health',
  method: 'GET'
};

const req = http.request(options, (res) => {
  let data = '';
  
  res.on('data', (chunk) => {
    data += chunk;
  });
  
  res.on('end', () => {
    try {
      const result = JSON.parse(data);
      console.log('✅ Server is running!');
      console.log('Port:', result.port);
      console.log('Status:', result.status);
      console.log('Cache:', result.cache);
      console.log('Exchanges configured:', result.exchanges.length);
      console.log('\nServer is ready for use!');
    } catch (e) {
      console.error('❌ Invalid response from server:', data);
    }
  });
});

req.on('error', (error) => {
  console.error('❌ Could not connect to server on port 9000');
  console.error('Error:', error.message);
  console.log('\nMake sure the server is running:');
  console.log('1. Run: npm install');
  console.log('2. Run: npm run dev');
});

req.end();
