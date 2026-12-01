import { chaveDaOrigem, cuponsDoPedido, normalizarCupom, normalizarOrigem } from './rastreio';

describe('normalizarCupom — o código como se compara', () => {
  it.each([
    ['sexta10', 'SEXTA10'],
    ['  Sexta 10 ', 'SEXTA10'],
    ['café\t10', 'CAFÉ10'],
    // "é" decomposto (e + acento) vira o mesmo do composto.
    ['café10', 'CAFÉ10'],
    ['', null],
    ['   ', null],
  ])('%j → %j', (bruto, esperado) => expect(normalizarCupom(bruto)).toBe(esperado));

  it('não é texto: nulo; longo: corta em 40', () => {
    expect(normalizarCupom(null)).toBeNull();
    expect(normalizarCupom(10)).toBeNull();
    expect(normalizarCupom('a'.repeat(50))).toHaveLength(40);
  });
});

describe('normalizarOrigem e chaveDaOrigem', () => {
  it('a origem fica como veio, aparada e com espaços simples; a chave ignora maiúsculas', () => {
    expect(normalizarOrigem('  Bio   Insta ')).toBe('Bio Insta');
    expect(normalizarOrigem('')).toBeNull();
    expect(normalizarOrigem(undefined)).toBeNull();
    expect(normalizarOrigem('x'.repeat(90))).toHaveLength(80);
    expect(chaveDaOrigem('Instagram')).toBe(chaveDaOrigem('INSTAGRAM'));
    expect(chaveDaOrigem('Anúncio')).toBe(chaveDaOrigem('ANÚNCIO'));
  });
});

describe('cuponsDoPedido — discounts[] do detalhe do pedido (doc do Cardápio Web)', () => {
  it('só o desconto de cupom com código, sem repetir', () => {
    const descontos = [
      // O exemplo da documentação: desconto avulso, sem cupom.
      { kind: 'discount', category: 'other', total: 3, total_points: 0, coupon_id: null, coupon_name: null, item_id: null, item_name: null },
      { kind: 'discount', category: 'coupon', total: 5, coupon_id: 10, coupon_name: 'Sexta', coupon_code: 'sexta10' },
      { kind: 'free_delivery', category: 'coupon', total: 6, coupon_id: 11, coupon_name: 'Frete', coupon_code: 'SEXTA10' },
      // Cupom aplicado sozinho: sem código.
      { kind: 'discount', category: 'coupon', total: 2, coupon_id: 12, coupon_name: 'Automático', coupon_code: null },
      { kind: 'item', category: 'loyalty', total: 0, total_points: 100, item_id: 9, item_name: 'Batata' },
    ];
    expect(cuponsDoPedido(descontos)).toEqual(['SEXTA10']);
  });

  it('código em desconto que não é de cupom não conta (a doc só o manda no cupom; o filtro segura o caso estranho)', () => {
    expect(cuponsDoPedido([{ kind: 'discount', category: 'other', coupon_code: 'NAOCUPOM' }, { category: 'loyalty', coupon_code: 'PONTOS' }])).toEqual([]);
  });

  it('sem descontos, ou formato estranho: lista vazia; no máximo 10', () => {
    expect(cuponsDoPedido(undefined)).toEqual([]);
    expect(cuponsDoPedido(null)).toEqual([]);
    expect(cuponsDoPedido('cupom')).toEqual([]);
    expect(cuponsDoPedido([null, 1, { category: 'coupon' }])).toEqual([]);
    const muitos = Array.from({ length: 15 }, (_, i) => ({ category: 'coupon', coupon_code: `C${i}` }));
    expect(cuponsDoPedido(muitos)).toHaveLength(10);
  });
});
