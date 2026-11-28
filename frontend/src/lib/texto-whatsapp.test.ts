import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { partesDoTexto } from './texto-whatsapp.ts';

describe('o texto como o WhatsApp mostra', () => {
  it('negrito, itálico, riscado e monoespaçado', () => {
    assert.deepEqual(partesDoTexto('*a* _b_ ~c~ ```d```'), [
      { texto: 'a', negrito: true },
      { texto: ' ' },
      { texto: 'b', italico: true },
      { texto: ' ' },
      { texto: 'c', riscado: true },
      { texto: ' ' },
      { texto: 'd', mono: true },
    ]);
  });

  it('a mensagem real: emoji antes, pontuação dentro, cupom com cifrão', () => {
    assert.deepEqual(partesDoTexto('🔥 *BATEU A FOME? RESOLVE!* 🍟\nUse *Cupom5$* hoje'), [
      { texto: '🔥 ' },
      { texto: 'BATEU A FOME? RESOLVE!', negrito: true },
      { texto: ' 🍟\nUse ' },
      { texto: 'Cupom5$', negrito: true },
      { texto: ' hoje' },
    ]);
  });

  it('um estilo dentro do outro', () => {
    assert.deepEqual(partesDoTexto('*_junto_*'), [{ texto: 'junto', negrito: true, italico: true }]);
  });

  it('link com sublinhado e conta com asterisco ficam como estão', () => {
    for (const texto of ['https://x.example/a_b_c?d=e_f', '2*3*4', '* solto *', '*abre\nfecha*', 'sem nada']) {
      assert.deepEqual(partesDoTexto(texto), [{ texto }]);
    }
  });

  it('nada se perde: juntar as partes devolve o texto sem os sinais', () => {
    assert.equal(
      partesDoTexto('Oi *Ana*, veja _isto_ em https://x.example/a_b')
        .map((p) => p.texto)
        .join(''),
      'Oi Ana, veja isto em https://x.example/a_b',
    );
    assert.deepEqual(partesDoTexto(''), []);
  });
});
