// SMS length as the networks count it. Pure, so the tests can run it.

const GSM7_BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
/** These take two units (an escape and the character). */
const GSM7_EXTENDED = '^{}\\[~]|€\f';

export type SmsSegmentInfo = {
  /** Units used: septets in GSM-7, UTF-16 units in UCS-2 (an emoji is 2). */
  chars: number;
  encoding: 'GSM-7' | 'UCS-2';
  segments: number;
  perSegment: number;
  remaining: number;
};

export function smsSegmentInfo(message: string): SmsSegmentInfo {
  const chars = [...message];
  const gsm = chars.every((ch) => GSM7_BASIC.includes(ch) || GSM7_EXTENDED.includes(ch));
  const cost = (ch: string) => (gsm ? (GSM7_EXTENDED.includes(ch) ? 2 : 1) : ch.length);
  const units = chars.reduce((sum, ch) => sum + cost(ch), 0);
  const single = gsm ? 160 : 70;
  const multi = gsm ? 153 : 67;

  if (units <= single) {
    return { chars: units, encoding: gsm ? 'GSM-7' : 'UCS-2', segments: units ? 1 : 0, perSegment: single, remaining: single - units };
  }
  // A two-unit character is never cut in half: it moves to the next part and leaves one unit unused.
  let segments = 1;
  let used = 0;
  for (const ch of chars) {
    const c = cost(ch);
    if (used + c > multi) {
      segments += 1;
      used = 0;
    }
    used += c;
  }
  return { chars: units, encoding: gsm ? 'GSM-7' : 'UCS-2', segments, perSegment: multi, remaining: multi - used };
}
