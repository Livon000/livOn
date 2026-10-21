import twilio from 'twilio';

const {
  TWILIO_ACCOUNT_SID,
  TWILIO_AUTH_TOKEN,
  TWILIO_FROM_NUMBER,
  OTP_LENGTH = '6',
} = process.env;

const hasTwilio = Boolean(TWILIO_ACCOUNT_SID && TWILIO_AUTH_TOKEN && TWILIO_FROM_NUMBER);
const client = hasTwilio ? twilio(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN) : null;

export function generateOtp() {
  const len = Number(OTP_LENGTH);
  let code = '';
  for (let i = 0; i < len; i++) code += Math.floor(Math.random() * 10);
  return code;
}

/**
 * Sends an OTP via Twilio. If Twilio credentials are missing, falls back to
 * printing the code to the server console (dev mode) so the flow still works.
 * Returns { sent, mode }.
 */
export async function sendOtp(phone, code) {
  const text = `Your livOn verification code is ${code}. It expires in 5 minutes.`;
  if (!hasTwilio) {
    console.log(`[OTP] ${phone} -> ${code}  (Twilio not configured, console fallback)`);
    return { sent: true, mode: 'console' };
  }
  await client.messages.create({ body: text, from: TWILIO_FROM_NUMBER, to: phone });
  console.log(`[OTP] SMS sent to ${phone} via Twilio`);
  return { sent: true, mode: 'twilio' };
}
