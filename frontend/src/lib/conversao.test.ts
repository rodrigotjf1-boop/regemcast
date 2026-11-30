import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { janelaDigitada, porcentagem, rotuloDaJanela, seloDasVendas, textoDasHoras, textoDoRoas, textoDoRoi } from './conversao.ts';

describe('textos da conversão', () => {
  it('a janela', () => {
    assert.equal(rotuloDaJanela(1), '1º dia');
    assert.equal(rotuloDaJanela(5), 'Até 5 dias');
    assert.equal(janelaDigitada(' 7 '), 7);
    for (const ruim of ['0', '31', '2,5', 'abc', '', '-1', '100']) assert.equal(janelaDigitada(ruim), null);
  });

  it('porcentagem, ROAS, ROI e horas', () => {
    assert.equal(porcentagem(0.0532), '5,3%');
    assert.equal(porcentagem(0.25), '25%');
    assert.equal(porcentagem(null), '—');
    assert.equal(textoDoRoas(8.4), 'R$ 8,40 por R$ 1');
    assert.equal(textoDoRoi(7.4), '+740%');
    assert.equal(textoDoRoi(-0.5), '−50%');
    assert.equal(textoDoRoi(null), '—');
    assert.equal(textoDasHoras(0.5), '30 min');
    assert.equal(textoDasHoras(5.5), '5 h 30 min');
    assert.equal(textoDasHoras(30), '1 dia e 6 h');
    assert.equal(textoDasHoras(48), '2 dias');
  });

  it('o selo diz de onde vêm as vendas', () => {
    assert.equal(seloDasVendas([], true), 'Vendas do Cardápio Web');
    assert.equal(seloDasVendas(['cardapioweb', 'regem'], false), 'Vendas do Cardápio Web e do Regem');
    assert.equal(seloDasVendas([], false), 'Sem integração de vendas');
  });
});
