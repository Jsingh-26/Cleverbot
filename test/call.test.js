[object Object]
test('config reports uncapped true only when owner ACCESS_CODE header matches', async () => {
  process.env.GEMINI_API_KEY = 'x';
  process.env.ACCESS_CODE = 'demo-owner-secret';
  try {
    const guest = await (await config(new Request('https://x.test/api/call/config'))).json();
    assert.equal(guest.uncapped, false);
    assert.equal(guest.guestSeconds, 180);

    const owner = await (await config(new Request('https://x.test/api/call/config', {
      headers: { 'x-access-code': 'demo-owner-secret' },
    }))).json();
    assert.equal(owner.uncapped, true);
  } finally {
    delete process.env.ACCESS_CODE;
    delete process.env.GEMINI_API_KEY;
  }
});
