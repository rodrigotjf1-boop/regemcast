import { BadRequestException } from '@nestjs/common';

import { resumoDaConversao } from './conversao.regras';
import { lerPeriodo, PERIODO_MAXIMO_DIAS, totaisDoPeriodo, type CampanhaDoPeriodo } from './resultados.regras';

describe('lerPeriodo', () => {
  it('sem as datas: os últimos 30 dias até hoje (hoje entra), atravessando o mês e o ano', () => {
    expect(lerPeriodo(undefined, undefined, '2026-12-01')).toEqual({ de: '2026-11-02', ate: '2026-12-01' });
    expect(lerPeriodo('', null, '2026-01-10')).toEqual({ de: '2025-12-12', ate: '2026-01-10' });
  });

  it('as duas datas valem como vieram; o mesmo dia serve', () => {
    expect(lerPeriodo('2026-11-01', '2026-11-30', '2026-12-01')).toEqual({ de: '2026-11-01', ate: '2026-11-30' });
    expect(lerPeriodo(' 2026-11-15 ', '2026-11-15', '2026-12-01')).toEqual({ de: '2026-11-15', ate: '2026-11-15' });
    expect(lerPeriodo('2028-02-29', '2028-03-01', '2028-03-01')).toEqual({ de: '2028-02-29', ate: '2028-03-01' });
  });

  it(`até ${PERIODO_MAXIMO_DIAS} dias, os dois inclusive`, () => {
    expect(lerPeriodo('2026-01-01', '2027-01-01', '2027-01-01')).toEqual({ de: '2026-01-01', ate: '2027-01-01' });
    expect(() => lerPeriodo('2026-01-01', '2027-01-02', '2027-01-02')).toThrow(/até 366 dias/);
  });

  it.each([
    ['só uma data', '2026-11-01', undefined],
    ['data que não existe', '2026-02-30', '2026-03-01'],
    ['formato errado', '01/11/2026', '30/11/2026'],
    ['texto', 'ontem', 'hoje'],
  ])('recusa %s', (_caso, de, ate) => {
    expect(() => lerPeriodo(de, ate, '2026-12-01')).toThrow(BadRequestException);
  });

  it('início depois do fim: recusa com a frase', () => {
    expect(() => lerPeriodo('2026-11-30', '2026-11-01', '2026-12-01')).toThrow(/início vem depois/);
  });
});

describe('totaisDoPeriodo', () => {
  const campanha = (id: string, t: { entregues: number; compradores: number; pedidos: number; faturamentoCentavos: number }, custo: { moeda: string | null; gastoCentavos: number | null } | null): CampanhaDoPeriodo => ({
    id,
    nome: id,
    status: 'concluida',
    iniciadaEm: new Date('2026-11-20T12:00:00Z'),
    ...resumoDaConversao(3, { ...t, sobrepostos: 0, horasAtePrimeiroPedido: null, ultimaEntrega: null }, custo, new Date('2026-12-01T00:00:00Z')),
  });

  it('soma tudo; o ROAS só com as campanhas de custo conhecido, e diz quantas ficaram de fora', () => {
    const t = totaisDoPeriodo([
      campanha('a', { entregues: 1000, compradores: 60, pedidos: 70, faturamentoCentavos: 300_000 }, { moeda: 'BRL', gastoCentavos: 10_000 }),
      campanha('b', { entregues: 500, compradores: 20, pedidos: 25, faturamentoCentavos: 100_000 }, { moeda: 'BRL', gastoCentavos: 5_000 }),
      // Sem tarifa: fora do investido e do ROAS — o faturamento dela entra no total, não no retorno.
      campanha('c', { entregues: 300, compradores: 10, pedidos: 10, faturamentoCentavos: 50_000 }, { moeda: 'BRL', gastoCentavos: null }),
      // Cobrada em dólar: não se compara com reais.
      campanha('d', { entregues: 100, compradores: 1, pedidos: 1, faturamentoCentavos: 4_000 }, { moeda: 'USD', gastoCentavos: 900 }),
    ]);
    expect(t).toMatchObject({
      campanhas: 4,
      entregues: 1900,
      compradores: 91,
      pedidos: 106,
      faturamentoCentavos: 454_000,
      investidoCentavos: 15_000,
      semCusto: 2,
    });
    expect(t.roas).toBeCloseTo(400_000 / 15_000, 6);
    expect(t.roi).toBeCloseTo((400_000 - 15_000) / 15_000, 6);
  });

  it('nenhuma com custo: sem investido nem retorno; com custo zero (mensagens grátis): investido 0, sem retorno', () => {
    expect(totaisDoPeriodo([campanha('a', { entregues: 10, compradores: 1, pedidos: 1, faturamentoCentavos: 5000 }, null)])).toMatchObject({
      investidoCentavos: null,
      semCusto: 1,
      roas: null,
      roi: null,
    });
    expect(totaisDoPeriodo([campanha('a', { entregues: 10, compradores: 1, pedidos: 1, faturamentoCentavos: 5000 }, { moeda: 'BRL', gastoCentavos: 0 })])).toMatchObject({
      investidoCentavos: 0,
      semCusto: 0,
      roas: null,
    });
    expect(totaisDoPeriodo([])).toMatchObject({ campanhas: 0, faturamentoCentavos: 0, investidoCentavos: null, roas: null });
  });

  it('custo em outra moeda nunca soma com reais, mesmo que chegue com valor', () => {
    // Hoje o resumo já anula o custo em dólar; a soma do período confere a moeda por conta própria.
    const emDolar: CampanhaDoPeriodo = {
      ...campanha('d', { entregues: 100, compradores: 5, pedidos: 5, faturamentoCentavos: 20_000 }, null),
      investido: { centavos: 900, moeda: 'USD', motivo: null },
    };
    const emReais = campanha('a', { entregues: 100, compradores: 5, pedidos: 5, faturamentoCentavos: 10_000 }, { moeda: 'BRL', gastoCentavos: 1_000 });
    expect(totaisDoPeriodo([emDolar, emReais])).toMatchObject({ investidoCentavos: 1_000, semCusto: 1, faturamentoCentavos: 30_000 });
    expect(totaisDoPeriodo([emDolar, emReais]).roas).toBeCloseTo(10, 6);
  });
});
