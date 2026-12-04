process.env.NODE_ENV = 'test';
try {
  const m = await import('../src/app.js');
  const app = m.createApp();
  console.log('app ok', typeof app);
} catch (e) {
  console.error('LOAD FAILED:', e);
  process.exitCode = 1;
}
