import { BadRequestException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import {
  compararComControle,
  CONTROLE_PEQUENO,
  exigirTamanhoDoControle,
  PUBLICO_MINIMO_DO_CONTROLE,
  sorteioDoControle,
} from './controle.regras';

describe('compararComControle — quem recebeu × quem não recebeu (F5)', () => {
  it('diferença clara: 1.000 entregues com 10% comprando × 120 do controle com 2%', () => {
    const c = compararComControle(10, { entregues: 1000, compradores: 100 }, { pessoas: 120, compradores: 2, pedidos: 2, faturamentoCentavos: 8000 });
    expect(c.taxaRecebeu).toBeCloseTo(0.1, 6);
    expect(c.taxaControle).toBeCloseTo(2 / 120, 6);
    // 10% − 1,67% = 8,3 pontos; 8,33% de 1.000 = 83 compradores a mais.
    expect(c.diferencaPontos).toBe(8.3);
    expect(c.compradoresAMais).toBe(83);
    expect(c.confianca).toBe('clara');
    expect(c.grupoPequeno).toBe(false);
  });

  it('diferença pequena com grupo pequeno: pode ser acaso, e o grupo pequeno é dito', () => {
    const c = compararComControle(10, { entregues: 300, compradores: 30 }, { pessoas: 30, compradores: 2, pedidos: 2, faturamentoCentavos: 0 });
    // 10% × 6,7%: z ≈ 0,58 — longe de 1,96.
    expect(c.confianca).toBe('pode_ser_acaso');
    expect(c.grupoPequeno).toBe(true);
    expect(c.diferencaPontos).toBe(3.3);
  });

  it('o controle comprou MAIS: diferença negativa, nunca "a mais" negativo', () => {
    const c = compararComControle(10, { entregues: 1000, compradores: 50 }, { pessoas: 200, compradores: 30, pedidos: 30, faturamentoCentavos: 0 });
    expect(c.diferencaPontos).toBe(-10);
    expect(c.compradoresAMais).toBe(0);
    expect(c.confianca).toBe('clara');
  });

  it('ninguém comprou dos dois lados: sem diferença, pode ser acaso (sem divisão por zero)', () => {
    const c = compararComControle(10, { entregues: 500, compradores: 0 }, { pessoas: 60, compradores: 0, pedidos: 0, faturamentoCentavos: 0 });
    expect(c).toMatchObject({ diferencaPontos: 0, compradoresAMais: 0, confianca: 'pode_ser_acaso' });
  });

  it('sem entrega ainda: não compara', () => {
    const c = compararComControle(10, { entregues: 0, compradores: 0 }, { pessoas: 50, compradores: 1, pedidos: 1, faturamentoCentavos: 0 });
    expect(c).toMatchObject({ confianca: 'sem_entrega', taxaRecebeu: null, diferencaPontos: null, compradoresAMais: null, taxaControle: 0.02 });
  });

  it(`grupo de ${CONTROLE_PEQUENO} ou mais não é pequeno`, () => {
    const c = compararComControle(10, { entregues: 900, compradores: 90 }, { pessoas: CONTROLE_PEQUENO, compradores: 5, pedidos: 5, faturamentoCentavos: 0 });
    expect(c.grupoPequeno).toBe(false);
  });
});

describe('exigirTamanhoDoControle', () => {
  it(`recusa com menos de ${PUBLICO_MINIMO_DO_CONTROLE} pessoas no público (recebem + controle)`, () => {
    expect(() => exigirTamanhoDoControle(180, 19)).toThrow(BadRequestException);
    expect(() => exigirTamanhoDoControle(180, 19)).toThrow(/pelo menos 200 pessoas no público \(este tem 199\)/);
    expect(() => exigirTamanhoDoControle(180, 20)).not.toThrow();
  });
});

describe('sorteioDoControle', () => {
  it('a campanha e o percentual vão como parâmetro; o hash cobre o negativo', () => {
    const q = new PgDialect().sqlToQuery(sorteioDoControle('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', sql`c.id`, 10));
    expect(q.sql).toContain('hashtext');
    expect(q.sql).toContain('% 100) + 100) % 100');
    expect(q.sql).not.toContain('aaaaaaaa');
    expect(q.params).toEqual(['aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', 10]);
  });
});
