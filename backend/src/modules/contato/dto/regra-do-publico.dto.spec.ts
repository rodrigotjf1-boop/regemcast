/**
 * O escopo das regras da conversão (`periodo`, `campanha`) pelo MESMO
 * ValidationPipe da API (`whitelist` + `forbidNonWhitelisted`): campo sem
 * decorador seria recusado inteiro (V100). Vale no público salvo e no público
 * da campanha (prévia e montagem).
 */
// A cadeia do DTO da campanha passa pelo `config/env`, que é fail-fast no
// import: aqui nada toca banco, então o env vira objeto vazio (como no
// `publico-da-campanha.spec.ts`) — o CI não tem as variáveis.
jest.mock('../../../config/env', () => ({ env: {} }));

import { ValidationPipe } from '@nestjs/common';

import { PublicoDaCampanhaDto } from '../../campanha/dto/publico-da-campanha.dto';
import { CriarPublicoSalvoDto, EditarPublicoSalvoDto } from './regra-do-publico.dto';

const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  transformOptions: { enableImplicitConversion: false },
});
const CAMPANHA = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

describe.each([
  ['público salvo novo', CriarPublicoSalvoDto, (regras: unknown[]) => ({ nome: 'Compraram rápido', regras })],
  ['público salvo editado', EditarPublicoSalvoDto, (regras: unknown[]) => ({ regras })],
  ['público da campanha', PublicoDaCampanhaDto, (regras: unknown[]) => ({ origem: 'regras', regras })],
])('%s', (_nome, metatype, corpo) => {
  const passar = (regra: Record<string, unknown>) =>
    pipe.transform(corpo([{ campo: 'conv_comprou', comparacao: '=', valor: '3', ...regra }]), { type: 'body', metatype });

  it('aceita o período e a campanha, e os dois ausentes', async () => {
    await expect(passar({ periodo: 30 })).resolves.toMatchObject({ regras: [{ periodo: 30 }] });
    await expect(passar({ campanha: CAMPANHA })).resolves.toMatchObject({ regras: [{ campanha: CAMPANHA }] });
    await expect(passar({})).resolves.toMatchObject({ regras: [{ campo: 'conv_comprou', valor: '3' }] });
  });

  it.each([
    ['período zero', { periodo: 0 }],
    ['período acima de um ano', { periodo: 366 }],
    ['período em texto', { periodo: '30' }],
    ['período quebrado', { periodo: 1.5 }],
    ['campanha que não é id', { campanha: 'Black Friday' }],
    ['campo que não existe', { outra: 1 }],
  ])('recusa %s', async (_caso, regra) => {
    await expect(passar(regra)).rejects.toMatchObject({ status: 400 });
  });
});
