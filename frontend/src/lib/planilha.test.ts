import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { csv, reaisNaCelula } from './planilha.ts';

describe('a planilha (CSV)', () => {
  it('BOM, ponto e vírgula, aspas em tudo, vírgula decimal e \\r\\n', () => {
    assert.equal(csv(['Nome', 'Valor'], [['Promo', 12.5], ['Outra', 3]]), '﻿"Nome";"Valor"\r\n"Promo";"12,5"\r\n"Outra";"3"\r\n');
  });

  it('aspa interna dobrada; nulo vira célula vazia', () => {
    assert.equal(csv(['A'], [['Diga "oi"'], [null]]), '﻿"A"\r\n"Diga ""oi"""\r\n""\r\n');
  });

  it('texto que começa como fórmula ganha apóstrofo; número negativo não', () => {
    const saida = csv(['Nome', 'ROI'], [['=HYPERLINK("http://x","clique")', -0.5], ['+5', 1], ['-pizza', 0], ['@soma', 2], ['\tx', 3]]);
    const linhas = saida.replace('﻿', '').split('\r\n');
    assert.equal(linhas[1], '"\'=HYPERLINK(""http://x"",""clique"")";"-0,5"');
    assert.equal(linhas[2], '"\'+5";"1"');
    assert.equal(linhas[3], '"\'-pizza";"0"');
    assert.equal(linhas[4], '"\'@soma";"2"');
    assert.equal(linhas[5], '"\'\tx";"3"');
  });

  it('centavos em reais', () => {
    assert.equal(reaisNaCelula(12345), 123.45);
    assert.equal(reaisNaCelula(null), null);
  });
});
