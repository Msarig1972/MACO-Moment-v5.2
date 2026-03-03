// Test script for DELETE /api/soldiers/:id endpoint

async function testDeleteSoldier() {
  const baseUrl = 'http://localhost:9000';
  
  // Test soldier ID formats
  const testIds = [
    'soldier_123abc',  // Valid UUID format
    'sol_binance-1764287877315_1764288568692_0',  // Old format
    'non_existent_soldier',  // Non-existent
  ];
  
  for (const soldierId of testIds) {
    console.log(`\n--- Testing DELETE for soldier: ${soldierId} ---`);
    
    try {
      const response = await fetch(`${baseUrl}/api/soldiers/${soldierId}`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json'
        }
      });
      
      const contentType = response.headers.get('content-type');
      let data;
      
      if (contentType && contentType.includes('application/json')) {
        data = await response.json();
      } else {
        data = { error: await response.text() };
      }
      
      console.log(`Status: ${response.status}`);
      console.log(`Response:`, data);
      
      if (response.ok && data.success) {
        console.log(`✅ Successfully deleted soldier ${soldierId}`);
        if (data.deletedLogs) {
          console.log(`   Deleted ${data.deletedLogs} backtest logs`);
        }
      } else {
        console.log(`❌ Failed to delete: ${data.error || data.message || 'Unknown error'}`);
      }
      
    } catch (error) {
      console.error(`⚠️ Network error:`, error.message);
    }
  }
}

// Run test if server is running
console.log('Starting DELETE endpoint tests...');
console.log('Make sure the backend server is running on port 9000');

testDeleteSoldier().then(() => {
  console.log('\nTests completed');
}).catch(err => {
  console.error('Test failed:', err);
});
