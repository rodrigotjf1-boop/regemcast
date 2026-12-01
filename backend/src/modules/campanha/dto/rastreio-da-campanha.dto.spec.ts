/**
 * `PATCH /campanhas/:id/rastreio` pelo MESMO ValidationPipe da API
 * (`whitelist` + `forbidNonWhitelisted`): campo sem decorador seria recusado
 * inteiro (V100); ausente mantém, `null` limpa.
 */
import { ValidationPipe } from '@nestjs/common';

import { RastreioDaCampanhaDto } from './rastreio-da-campanha.dto';

const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  transformOptions: { enableImplicitConversion: false },
});
const passar = (corpo: unknown) => pipe.transform(corpo, { type: 'body', metatype: RastreioDaCampanhaDto });

describe('RastreioDaCampanhaDto', () => {
  it('aceita o cupom e a origem, cada um sozinho, nulos e o corpo vazio', async () => {
    await expect(passar({ cupom: 'SEXTA10', origem: 'insta' })).resolves.toMatchObject({ cupom: 'SEXTA10', origem: 'insta' });
    await expect(passar({ cupom: null })).resolves.toMatchObject({ cupom: null });
    await expect(passar({ origem: '' })).resolves.toMatchObject({ origem: '' });
    await expect(passar({})).resolves.toEqual({});
  });

  it.each([
    ['cupom em número', { cupom: 10 }],
    ['cupom com mais de 40', { cupom: 'x'.repeat(41) }],
    ['origem com mais de 80', { origem: 'x'.repeat(81) }],
    ['campo que não existe', { cupom: 'A', outro: 1 }],
  ])('recusa %s', async (_caso, corpo) => {
    await expect(passar(corpo)).rejects.toMatchObject({ status: 400 });
  });
});
