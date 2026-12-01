import { BadRequestException } from '@nestjs/common';

import {
  contandoAte,
  JANELA_PADRAO,
  lerJanela,
  montarCurva,
  rastreioDaCampanha,
  resumoDaConversao,
  retornoDoInvestido,
} from './conversao.regras';

describe('rastreioDaCampanha — o cupom e a origem que provam a campanha (F4)', () => {
  const envioComBotao = { cupom: { indice: 0, codigo: 'promo15' } };

  it('o cupom informado na tela vence o do botão; os dois normalizados', () => {
    expect(rastreioDaCampanha({ rastreioCupom: ' sexta 10 ', rastreioOrigem: null, envio: envioComBotao })).toEqual({
      cupom: 'SEXTA10',
      cupomDoBotao: false,
      origem: null,
    });
  });

  it('sem cupom informado, vale o do botão "copiar código" da mensagem', () => {
    expect(rastreioDaCampanha({ rastreioCupom: null, rastreioOrigem: ' insta ', envio: envioComBotao })).toEqual({
      cupom: 'PROMO15',
      cupomDoBotao: true,
      origem: 'insta',
    });
  });

  it('sem nada: nem cupom nem origem', () => {
    expect(rastreioDaCampanha({ rastreioCupom: '', rastreioOrigem: '', envio: null })).toEqual({ cupom: null, cupomDoBotao: false, origem: null });
    expect(rastreioDaCampanha({ rastreioCupom: null, rastreioOrigem: null, envio: { cabecalho: { tipo: 'texto' } } })).toEqual({
      cupom: null,
      cupomDoBotao: false,
      origem: null,
    });
  });
});

describe('janela da conversão', () => {
  it('ausente vale o padrão; os botões e o "Personalizar" de 1 a 30', () => {
    expect(lerJanela(undefined)).toBe(JANELA_PADRAO);
    expect(lerJanela('')).toBe(JANELA_PADRAO);
    expect(lerJanela('1')).toBe(1);
    expect(lerJanela('10')).toBe(10);
    expect(lerJanela(' 17 ')).toBe(17);
    expect(lerJanela(30)).toBe(30);
  });

  it.each(['0', '31', '2.5', '-3', 'abc', '3 dias', 1.5])('recusa %p', (bruto) => {
    expect(() => lerJanela(bruto)).toThrow(BadRequestException);
  });
});

describe('retorno sobre o que a Meta cobrou', () => {
  it('ROAS e ROI sobre o faturamento, em reais', () => {
    expect(retornoDoInvestido(84_000, { moeda: 'BRL', gastoCentavos: 10_000 })).toEqual({
      investidoCentavos: 10_000,
      moeda: 'BRL',
      motivo: null,
      roas: 8.4,
      roi: 7.4,
    });
  });

  it('sem moeda, em outra moeda, sem tarifa ou sem cobrança: não inventa o número e diz por quê', () => {
    expect(retornoDoInvestido(1000, { moeda: null, gastoCentavos: 10 }).motivo).toContain('moeda');
    const dolar = retornoDoInvestido(1000, { moeda: 'USD', gastoCentavos: 10 });
    expect(dolar).toMatchObject({ roas: null, roi: null, investidoCentavos: null });
    expect(dolar.motivo).toContain('USD');
    expect(retornoDoInvestido(1000, { moeda: 'BRL', gastoCentavos: null }).motivo).toContain('tarifa');
    expect(retornoDoInvestido(1000, { moeda: 'BRL', gastoCentavos: 0 })).toMatchObject({ investidoCentavos: 0, roas: null });
    expect(retornoDoInvestido(1000, null).roas).toBeNull();
  });
});

describe('curva dia a dia', () => {
  it('do 1º ao último dia da janela, com os dias vazios em zero e os acumulados', () => {
    const curva = montarCurva(
      4,
      [
        { dia: 1, pedidos: 2, faturamentoCentavos: 5000, novosCompradores: 2 },
        { dia: 3, pedidos: 1, faturamentoCentavos: 3000, novosCompradores: 0 },
      ],
      2000,
    );
    expect(curva.map((d) => d.dia)).toEqual([1, 2, 3, 4]);
    expect(curva[1]).toMatchObject({ pedidos: 0, faturamentoCentavos: 0, acumuladoCentavos: 5000, compradoresAcumulados: 2 });
    expect(curva[3]).toMatchObject({ acumuladoCentavos: 8000, pedidosAcumulados: 3, roasAcumulado: 4, roiAcumulado: 3 });
  });

  it('sem investido, o retorno da curva fica em branco', () => {
    expect(montarCurva(1, [], null)[0]).toMatchObject({ roasAcumulado: null, roiAcumulado: null });
  });
});

describe('resumo da campanha', () => {
  const agora = new Date('2026-11-29T12:00:00Z');

  it('conversão, ticket e a janela ainda aberta', () => {
    const r = resumoDaConversao(
      3,
      {
        entregues: 200,
        compradores: 10,
        pedidos: 12,
        faturamentoCentavos: 60_000,
        sobrepostos: 1,
        horasAtePrimeiroPedido: 5.5,
        ultimaEntrega: new Date('2026-11-28T12:00:00Z'),
      },
      { moeda: 'BRL', gastoCentavos: 5_000 },
      agora,
    );
    expect(r).toMatchObject({ conversao: 0.05, ticketMedioCentavos: 5000, roas: 12, roi: 11, sobrepostos: 1 });
    expect(r.contandoAte?.toISOString()).toBe('2026-12-01T12:00:00.000Z');
  });

  it('sem entrega: conversão e ticket em branco, nada contando', () => {
    const r = resumoDaConversao(
      3,
      { entregues: 0, compradores: 0, pedidos: 0, faturamentoCentavos: 0, sobrepostos: 0, horasAtePrimeiroPedido: null, ultimaEntrega: null },
      null,
      agora,
    );
    expect(r).toMatchObject({ conversao: null, ticketMedioCentavos: null, contandoAte: null });
  });

  it('janela que já fechou não está contando', () => {
    expect(contandoAte(new Date('2026-11-20T12:00:00Z'), 3, agora)).toBeNull();
  });
});
