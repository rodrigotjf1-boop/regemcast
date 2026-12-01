/**
 * O arquivo do topo e o cupom da campanha, pelo MESMO ValidationPipe da API
 * (`whitelist` + `forbidNonWhitelisted`): campo sem decorador seria recusado.
 */
import { ValidationPipe } from '@nestjs/common';

import { CriarCampanhaDto } from './criar-campanha.dto';
import { EditarCampanhaDto } from './editar-campanha.dto';

const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  transformOptions: { enableImplicitConversion: false },
});
const MIDIA = 'midia:55555555-5555-4555-8555-555555555555';
const BASE = { nome: 'Sabadou', modeloNome: 'black_friday1', modeloIdioma: 'pt_BR', destinatarios: [{ telefone: '5521999990000' }] };

describe.each([
  ['criar', CriarCampanhaDto, BASE],
  ['editar', EditarCampanhaDto, {}],
])('%s', (_nome, metatype, base) => {
  const passar = (extra: Record<string, unknown>) => pipe.transform({ ...base, ...extra }, { type: 'body', metatype });

  it('aceita o arquivo guardado, o cupom, e nulo nos dois', async () => {
    await expect(passar({ midiaCabecalho: MIDIA, cupomCodigo: 'BLACK10' })).resolves.toMatchObject({ midiaCabecalho: MIDIA, cupomCodigo: 'BLACK10' });
    await expect(passar({ midiaCabecalho: null, cupomCodigo: null })).resolves.toMatchObject({ midiaCabecalho: null, cupomCodigo: null });
    await expect(passar({})).resolves.not.toHaveProperty('midiaCabecalho', expect.anything());
  });

  it.each([['endereço da internet', 'https://x.example/a.jpg'], ['id torto', 'midia:1'], ['número', 5], ['vazio', '']])(
    'arquivo: recusa %s',
    async (_caso, midiaCabecalho) => {
      await expect(passar({ midiaCabecalho })).rejects.toMatchObject({ status: 400 });
    },
  );

  it('cupom: até 20 caracteres', async () => {
    await expect(passar({ cupomCodigo: 'x'.repeat(20) })).resolves.toBeDefined();
    await expect(passar({ cupomCodigo: 'x'.repeat(21) })).rejects.toMatchObject({ status: 400 });
  });

  it('grupo de controle (F5): sim ou não; ausente fica ausente (mantém/desligado); texto é recusado', async () => {
    await expect(passar({ grupoDeControle: true })).resolves.toMatchObject({ grupoDeControle: true });
    await expect(passar({ grupoDeControle: false })).resolves.toMatchObject({ grupoDeControle: false });
    expect(((await passar({})) as { grupoDeControle?: boolean }).grupoDeControle).toBeUndefined();
    await expect(passar({ grupoDeControle: 'sim' })).rejects.toMatchObject({ status: 400 });
  });
});
