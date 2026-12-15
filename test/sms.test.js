const test = require('node:test');
const assert = require('node:assert/strict');
const { createProvider } = require('../utils/smsProviders/africasTalkingProvider');
const { normalizePhone } = require('../utils/phoneVerification');

const env = { AFRICASTALKING_USERNAME: 'fixture', AFRICASTALKING_API_KEY: 'fixture-key', AFRICASTALKING_SENDER_ID: 'Neara' };
const sms = { to: '+260970000001', message: 'Fixture' };
const reply = recipient => Response.json({ SMSMessageData: { Recipients: [recipient] } }, { status: 201 });

test('Zambian mobile formats normalize before destination throttling', () => {
  for (const value of ['0970000001', '970 000 001', '+260970000001', '260970000001']) {
    assert.equal(normalizePhone(value), sms.to);
  }
  assert.equal(normalizePhone('0770000001'), '+260770000001');
  for (const value of ['+44970000001', 'text970000001', '123', [], '+260211123456', '09700000011']) {
    assert.equal(normalizePhone(value), null);
  }
});

test('accepts processed, sent and queued responses and sends the right request', async () => {
  for (const statusCode of ['100', 101, 102]) {
    const provider = createProvider(env, async (url, opts) => {
      assert.equal(url, 'https://api.africastalking.com/version1/messaging');
      assert.equal(opts.headers.apiKey, env.AFRICASTALKING_API_KEY);
      assert.equal(opts.body.get('from'), 'Neara');
      assert.equal(opts.body.get('to'), sms.to);
      assert.equal(opts.body.get('message'), sms.message);
      return reply({ number: sms.to, statusCode, messageId: 'abc' });
    });
    const result = await provider.sendSms(sms);
    assert.equal(result.ok, true);
    assert.equal(result.messageId, 'abc');
  }
});

test('production rejects sandbox; malformed and failed responses do not leak provider details', async () => {
  const sandbox = createProvider({ ...env, AFRICASTALKING_USERNAME: 'sandbox', NODE_ENV: 'production' });
  assert.equal(sandbox.isConfigured(), false);
  for (const response of [
    reply({ statusCode: 405, status: 'Success' }), reply({ number: '+260770000001', statusCode: 101 }),
    Response.json({}), Response.json({ error: 'sensitive' }, { status: 401 }),
  ]) {
    const result = await createProvider(env, async () => response).sendSms(sms);
    assert.equal(result.ok, false);
    assert.doesNotMatch(JSON.stringify(result), /sensitive|fixture-key|260970/);
  }
});

test('concurrency is bounded, timeouts release capacity and never retry', async () => {
  let calls = 0;
  const provider = createProvider({ ...env, SMS_MAX_IN_FLIGHT: '4', SMS_TIMEOUT_MS: '500' },
    async (_, { signal }) => {
      calls++;
      if (calls > 4) return reply({ statusCode: 101 });
      return new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error('No abort')), 1500);
        signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); });
      });
    });
  const results = await Promise.all(Array.from({ length: 100 }, () => provider.sendSms(sms)));
  assert.equal(results.filter(r => r.reason === 'busy').length, 96);
  assert.equal(results.filter(r => r.reason === 'timeout').length, 4);
  assert.equal(calls, 4);
  assert.equal((await provider.sendSms(sms)).ok, true);
});
