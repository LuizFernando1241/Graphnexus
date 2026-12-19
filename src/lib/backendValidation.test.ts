import { describe, expect, it } from 'vitest';
import { normalizeDate, normalizeLinkIndex, normalizeRecurrence, boundedInteger } from '../../supabase/functions/_shared/validation';
describe('IA: normalização confiável', () => {
  it('rejeita 31 de fevereiro sem deslocar para março', () => { expect(normalizeDate('2026-02-31')).toBeNull(); });
  it('aceita dia bissexto existente', () => { expect(normalizeDate('2024-02-29')).toBe('2024-02-29'); });
  it('não trunca datas com sufixo inválido', () => { expect(normalizeDate('2026-12-18oops')).toBeNull(); });
  it('ausência de vínculo não vira índice zero', () => { expect(normalizeLinkIndex(null, 2)).toBeNull(); });
  it('aceita zero somente quando fornecido como inteiro', () => { expect(normalizeLinkIndex(0, 2)).toBe(0); expect(normalizeLinkIndex('0', 2)).toBeNull(); });
  it('rejeita vínculo fora dos itens retornados', () => { expect(normalizeLinkIndex(2, 2)).toBeNull(); });
  it('recorrência exige intervalo positivo', () => { expect(normalizeRecurrence('every:0:week')).toBeNull(); expect(normalizeRecurrence('every:-1:day')).toBeNull(); });
  it('limites de consultas nunca são negativos', () => { expect(boundedInteger(-1, 8, 20)).toBe(1); expect(boundedInteger(500, 8, 20)).toBe(20); });
});
