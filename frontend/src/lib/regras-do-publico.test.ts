import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  ajustarParte,
  comPeriodo,
  escolherCampanha,
  mesmasRegras,
  paraATela,
  paraEnviar,
  periodoDigitado,
  publicoDasRegras,
  publicoProntoDaConversao,
  regraNova,
  regrasCompletas,
  tamanhoDaParte,
  temPublicoProntoDaConversao,
  trocarCampo,
  type RegraNaTela,
} from './regras-do-publico.ts';
import type { CatalogoDasRegras } from './tipos.ts';

const NUMERICAS = [
  { valor: '=', nome: 'é igual a' },
  { valor: '!=', nome: 'não é igual a' },
  { valor: '>', nome: 'é maior que' },
  { valor: '<', nome: 'é menor que' },
  { valor: '>=', nome: 'é maior ou igual a' },
  { valor: '<=', nome: 'é menor ou igual a' },
] as const;

const CATALOGO: CatalogoDasRegras = {
  campos: [
    { id: 'total_pedidos', nome: 'Total de pedidos', grupo: 'Compras', tipo: 'numero' },
    { id: 'dias_ultimo_pedido', nome: 'Dias desde o último pedido', grupo: 'Compras', tipo: 'dias' },
    { id: 'cashback_dias', nome: 'Dias para o cashback vencer', grupo: 'Cashback', tipo: 'dias' },
    { id: 'primeiro_pedido', nome: 'Data do primeiro pedido', grupo: 'Compras', tipo: 'data' },
    { id: 'bairro', nome: 'Bairro', grupo: 'Onde', tipo: 'lista', opcoesDe: 'bairros' },
    { id: 'jeito', nome: 'Jeito de comprar', grupo: 'Onde', tipo: 'lista', opcoes: [{ valor: 'entrega', nome: 'Entrega' }] },
    { id: 'conv_recebeu', nome: 'Recebeu campanha', grupo: 'Conversão (Cardápio Web)', tipo: 'recebeu' },
    { id: 'conv_comprou', nome: 'Comprou depois da campanha', grupo: 'Conversão (Cardápio Web)', tipo: 'janela', escopo: true },
    { id: 'conv_dias', nome: 'Dias até comprar depois da campanha', grupo: 'Conversão (Cardápio Web)', tipo: 'dias', escopo: true },
  ],
  comparacoes: {
    numero: [...NUMERICAS],
    reais: [...NUMERICAS],
    dias: [...NUMERICAS],
    data: [
      { valor: '=', nome: 'é no dia' },
      { valor: '>', nome: 'é depois de' },
    ],
    lista: [
      { valor: '=', nome: 'é' },
      { valor: '!=', nome: 'não é' },
    ],
    recebeu: [
      { valor: '=', nome: 'sim, nos últimos' },
      { valor: '!=', nome: 'não, nos últimos' },
    ],
    janela: [
      { valor: '=', nome: 'sim, em até' },
      { valor: '!=', nome: 'não, em até' },
    ],
  },
  maxRegras: 10,
};

const regra = (campo: string, comparacao: RegraNaTela['comparacao'], valor: string): RegraNaTela => ({
  chave: `${campo}-${valor}`,
  campo,
  comparacao,
  valor,
});

describe('regras do público na tela', () => {
  it('a regra nova nasce no primeiro campo, com "é maior ou igual a" e sem valor', () => {
    const r = regraNova(CATALOGO);
    assert.ok(r);
    assert.equal(r.campo, 'total_pedidos');
    assert.equal(r.comparacao, '>=');
    assert.equal(r.valor, '');
  });

  it('trocar para outro campo do mesmo tipo guarda a comparação e o valor', () => {
    const r = trocarCampo(CATALOGO, regra('dias_ultimo_pedido', '>', '45'), 'cashback_dias');
    assert.equal(r.campo, 'cashback_dias');
    assert.equal(r.comparacao, '>');
    assert.equal(r.valor, '45');
  });

  it('número e dias são tipos diferentes: a troca entre eles limpa o valor', () => {
    const r = trocarCampo(CATALOGO, regra('total_pedidos', '>', '3'), 'dias_ultimo_pedido');
    assert.equal(r.comparacao, '>=');
    assert.equal(r.valor, '');
  });

  it('trocar para outro tipo limpa o valor e volta a comparação à inicial do tipo novo', () => {
    const r = trocarCampo(CATALOGO, regra('total_pedidos', '>', '3'), 'primeiro_pedido');
    assert.equal(r.campo, 'primeiro_pedido');
    assert.equal(r.comparacao, '=');
    assert.equal(r.valor, '');
    const l = trocarCampo(CATALOGO, regra('total_pedidos', '<=', '3'), 'bairro');
    assert.equal(l.comparacao, '=');
    assert.equal(l.valor, '');
  });

  it('de uma lista para outra lista: a comparação fica, o valor (que era da outra lista) some', () => {
    const r = trocarCampo(CATALOGO, regra('bairro', '!=', 'Centro'), 'jeito');
    assert.equal(r.comparacao, '!=');
    assert.equal(r.valor, '');
  });

  it('só monta o público com todas as regras preenchidas', () => {
    assert.equal(regrasCompletas([]), false);
    assert.equal(publicoDasRegras([regra('total_pedidos', '>=', '3'), regra('bairro', '=', ' ')], null, null), null);
    const p = publicoDasRegras([regra('total_pedidos', '>=', ' 3 ')], null, null);
    assert.deepEqual(p, { origem: 'regras', regras: [{ campo: 'total_pedidos', comparacao: '>=', valor: '3' }] });
  });

  it('leva o público salvo e a parte só quando há', () => {
    const p = publicoDasRegras([regra('total_pedidos', '>=', '3')], 'salvo-1', { de: 1, ate: 500 });
    assert.equal(p?.publicoSalvoId, 'salvo-1');
    assert.equal(p?.parteDe, 1);
    assert.equal(p?.parteAte, 500);
  });

  it('o público salvo vale enquanto as regras são as mesmas, na mesma ordem', () => {
    const a = [regra('total_pedidos', '>=', '3'), regra('dias_ultimo_pedido', '>', '45')];
    assert.equal(mesmasRegras(a, [{ campo: 'total_pedidos', comparacao: '>=', valor: '3' }, { campo: 'dias_ultimo_pedido', comparacao: '>', valor: '45' }]), true);
    assert.equal(mesmasRegras(a, [a[1], a[0]]), false);
    assert.equal(mesmasRegras(a, [a[0], { ...a[1], valor: '46' }]), false);
    assert.equal(mesmasRegras(a, [a[0]]), false);
  });

  it('a parte fica dentro do público: de pelo menos 1, até pelo menos de, os dois até o total', () => {
    assert.deepEqual(ajustarParte(0, 500, 300), { de: 1, ate: 300 });
    assert.deepEqual(ajustarParte(400, 200, 1000), { de: 400, ate: 400 });
    assert.deepEqual(ajustarParte(900, 2000, 500), { de: 500, ate: 500 });
    assert.deepEqual(ajustarParte(Number.NaN, Number.NaN, null), { de: 1, ate: 1 });
    assert.deepEqual(ajustarParte(10, 20, null), { de: 10, ate: 20 });
    assert.equal(tamanhoDaParte({ de: 101, ate: 600 }), 500);
  });
});

describe('regras da conversão na tela', () => {
  const CAMPANHA = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

  it('o campo com escopo nasce com os últimos 60 dias; o que não tem escopo perde o período e a campanha', () => {
    const r = trocarCampo(CATALOGO, regra('total_pedidos', '>=', '3'), 'conv_comprou');
    assert.equal(r.comparacao, '=');
    assert.equal(r.periodo, 60);
    assert.equal(r.campanha, undefined);
    const volta = trocarCampo(CATALOGO, { ...r, campanha: CAMPANHA }, 'total_pedidos');
    assert.equal('periodo' in volta, false);
    assert.equal('campanha' in volta, false);
    // "Recebeu campanha" não tem escopo: o valor é o próprio período.
    assert.equal('periodo' in trocarCampo(CATALOGO, r, 'conv_recebeu'), false);
  });

  it('entre dois campos com escopo, a campanha escolhida fica', () => {
    const r = trocarCampo(CATALOGO, { ...regra('conv_comprou', '=', '3'), campanha: CAMPANHA }, 'conv_dias');
    assert.equal(r.campanha, CAMPANHA);
    assert.deepEqual(paraEnviar([r])[0].campanha, CAMPANHA);
    // Dias e dias: "Dias até comprar" e "Dias desde o último pedido" — o valor fica, o escopo sai.
    const d = trocarCampo(CATALOGO, { ...regra('conv_dias', '<=', '2'), periodo: 30 }, 'dias_ultimo_pedido');
    assert.equal(d.valor, '2');
    assert.equal('periodo' in d, false);
  });

  it('com a campanha, ao servidor vai só ela; voltar a "qualquer campanha" traz o período de antes', () => {
    const r = escolherCampanha({ ...regra('conv_comprou', '=', '3'), periodo: 30 }, CAMPANHA);
    assert.deepEqual(paraEnviar([r]), [{ campo: 'conv_comprou', comparacao: '=', valor: '3', campanha: CAMPANHA }]);
    const qualquer = escolherCampanha(r, '');
    assert.deepEqual([qualquer.campanha, qualquer.periodo], [undefined, 30]);
    // Sem período antes (a regra veio do servidor com a campanha): os 60 dias.
    const doServidor = escolherCampanha(paraATela([{ campo: 'conv_comprou', comparacao: '=', valor: '3', campanha: CAMPANHA }])[0], '');
    assert.equal(doServidor.periodo, 60);
    assert.equal(comPeriodo(qualquer, 15).periodo, 15);
    assert.equal('campanha' in comPeriodo(r, 15), false);
  });

  it('o período digitado só vale inteiro de 1 a 365', () => {
    assert.equal(periodoDigitado('30'), 30);
    assert.equal(periodoDigitado(' 365 '), 365);
    for (const torto of ['', '0', '366', '2.5', '-3', 'abc', '1e2']) assert.equal(periodoDigitado(torto), null, torto);
  });

  it('o escopo vai ao servidor e decide se o público salvo ainda vale', () => {
    const r = { ...regra('conv_comprou', '=', ' 3 '), periodo: 30 };
    assert.deepEqual(paraEnviar([r]), [{ campo: 'conv_comprou', comparacao: '=', valor: '3', periodo: 30 }]);
    const c = { ...regra('conv_comprou', '=', '3'), campanha: CAMPANHA };
    assert.deepEqual(paraEnviar([c]), [{ campo: 'conv_comprou', comparacao: '=', valor: '3', campanha: CAMPANHA }]);
    const gravada = { campo: 'conv_comprou', comparacao: '=' as const, valor: '3', periodo: 30 };
    assert.equal(mesmasRegras([r], [gravada]), true);
    assert.equal(mesmasRegras([{ ...r, periodo: 31 }], [gravada]), false);
    assert.equal(mesmasRegras([c], [gravada]), false);
    assert.deepEqual(paraATela([gravada])[0].periodo, 30);
  });

  it('o público pronto: quem recebeu campanha nos últimos 60 dias, só se o servidor tem o campo', () => {
    const p = publicoProntoDaConversao(CATALOGO);
    assert.deepEqual(p?.map(({ campo, comparacao, valor }) => ({ campo, comparacao, valor })), [
      { campo: 'conv_recebeu', comparacao: '=', valor: '60' },
    ]);
    const semConversao = { ...CATALOGO, campos: CATALOGO.campos.filter((c) => !c.id.startsWith('conv_')) };
    assert.equal(publicoProntoDaConversao(semConversao), null);
    assert.equal(temPublicoProntoDaConversao(semConversao), false);
  });
});
