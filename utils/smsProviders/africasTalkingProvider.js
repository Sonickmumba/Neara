const provider = 'africas_talking';

function createProvider(env, request = fetch) {
  const username = env.AFRICASTALKING_USERNAME?.trim();
  const key = env.AFRICASTALKING_API_KEY?.trim();
  const sender = env.AFRICASTALKING_SENDER_ID?.trim();
  const sandbox = username?.toLowerCase() === 'sandbox';
  const url = sandbox
    ? 'https://api.sandbox.africastalking.com/version1/messaging'
    : 'https://api.africastalking.com/version1/messaging';
  const isConfigured = () => Boolean(username && key && !(sandbox && env.NODE_ENV === 'production'));
  const max = Number(env.SMS_MAX_IN_FLIGHT || 10);
  const timeout = Number(env.SMS_TIMEOUT_MS || 8000);
  if (!Number.isInteger(max) || max < 1 || max > 500 ||
      !Number.isInteger(timeout) || timeout < 500 || timeout > 30000) {
    throw new Error('Invalid SMS_MAX_IN_FLIGHT or SMS_TIMEOUT_MS');
  }
  let active = 0;

  async function sendSms({ to, message }) {
    const result = { provider, configured: isConfigured(), ok: false };
    if (!result.configured) return { ...result, reason: 'unconfigured' };
    if (active >= max) return { ...result, reason: 'busy' };

    active++;
    try {
      // Use an abortable request. Never retry a POST with an ambiguous outcome.
      const response = await request(url, {
        method: 'POST',
        headers: { apiKey: key, Accept: 'application/json' },
        body: new URLSearchParams({
          username, to, message, bulkSMSMode: '1', ...(sender ? { from: sender } : {}),
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(timeout),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return { ...result, reason: 'http_error', httpStatus: response.status };
      }
      const data = await response.json();
      const recipients = data?.SMSMessageData?.Recipients;
      const recipient = Array.isArray(recipients) && recipients.length === 1 && recipients[0];
      if (!recipient || (recipient.number && recipient.number !== to)) {
        return { ...result, reason: 'invalid_response' };
      }
      const statusCode = Number(recipient.statusCode);
      if (![100, 101, 102].includes(statusCode)) {
        return { ...result, reason: 'rejected', statusCode };
      }
      return { ...result, ok: true, statusCode, messageId: recipient.messageId, sandbox };
    } catch (err) {
      const reason = err.name === 'TimeoutError' || err.name === 'AbortError' ? 'timeout' : 'network_error';
      return { ...result, reason };
    } finally {
      active--;
    }
  }

  return { isConfigured, sendSms };
}

module.exports = { ...createProvider(process.env), createProvider };
