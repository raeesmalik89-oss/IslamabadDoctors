import { describe, expect, it } from 'vitest';
import { parsePkMobile, parsePkPhone } from '../src/lib/phone.js';

describe('Pakistani phone normalisation', () => {
  it.each([
    '03001234567', '0300-1234567', '0300 1234567', '+92 300 1234567', '+923001234567',
    '923001234567', '0092 300 1234567', '3001234567', '(0300) 123-4567', '۰۳۰۰۱۲۳۴۵۶۷', '٠٣٠٠١٢٣٤٥٦٧',
  ])('accepts %s as +923001234567', (input) => {
    expect(parsePkMobile(input)?.e164).toBe('+923001234567');
  });

  it('covers every mobile network prefix', () => {
    for (const p of ['300', '311', '321', '333', '345', '355']) {
      expect(parsePkMobile(`0${p}1234567`)?.kind).toBe('mobile');
    }
  });

  it.each(['0300123456', '030012345678', '0390 1234567', '+1 202 555 0100', '0300-12345abc', '', 'null', '0'.repeat(50)])(
    'rejects %s', (input) => { expect(parsePkMobile(input)).toBeNull(); },
  );

  it('parses Islamabad landlines and UAN but refuses them for OTP', () => {
    expect(parsePkPhone('051-2800500')).toMatchObject({ e164: '+92512800500', kind: 'landline', display: '051 2800500' });
    expect(parsePkPhone('051-111-222-333')).toMatchObject({ e164: '+9251111222333', kind: 'landline' });
    expect(parsePkMobile('051-2800500')).toBeNull();
  });

  it('formats for display', () => {
    expect(parsePkMobile('+923331234567')?.display).toBe('0333 1234567');
  });
});
