/**
 * OS AVISOS AO MISTER, sem banco nem rede: o corpo (só fatos), a assinatura, a conta da volta, a linha da tela
 * e o que fazer com cada resposta do Regem.
 */
import { conferirAviso, problemaDaProposta } from '../../dms/integracao-dms';
import type { PedidoParaOMister } from '../aprovacao/aprovacao.consulta';
import {
  PERMISSAO_DO_MISTER,
  assinarEnvio,
  avisosAoMisterLigados,
  chaveDoPedido,
  lerEstadoDoMister,
  lerResposta,
  nomeDaCampanha,
  passosDaVolta,
  propostaDaCampanha,
  situacaoDosAvisosAoMister,
  situacaoDoPedido,
  type Aberta,
  type ConexaoDoMister,
  type EstadoDoMister,
} from './avisos-ao-mister.regras';
import { corpoDoPedido } from './regem-clique.regras';
import { EMPRESA, LIGACAO, SEGREDO } from './regem-do-mister.teste';

const AGORA = new Date('2027-03-05T17:00:00.000Z');
const LIGADA_EM = new Date('2027-03-01T12:00:00.000Z');
const OUTRA_EMPRESA = '00000000-0000-4000-8000-00000000e002';
const H = 60;
const antes = (min: number) => new Date(AGORA.getTime() - min * 60_000);
const pedido = (id: string, min: number, o: Partial<PedidoParaOMister> = {}): PedidoParaOMister => ({
  id,
  situacao: 'aguardando',
  criadoEm: antes(min),
  venceEm: antes(min - 24 * H),
  nome: 'Combo da sexta',
  pessoas: 340,
  moeda: 'BRL',
  custoCentavos: 2_380,
  ...o,
});
const conexao = (o: Partial<ConexaoDoMister> = {}): ConexaoDoMister => ({
  origem: 'clique',
  credencialCifrada: 'v1:x',
  empresaId: EMPRESA,
  escopos: ['clientes.ler', PERMISSAO_DO_MISTER],
  ligadaEm: LIGADA_EM,
  ...o,
});
const proposta = (p: PedidoParaOMister) => propostaDaCampanha({ numero: 'cast-1', chave: chaveDoPedido(p.id), empresa: EMPRESA, pedido: p, agora: AGORA });

describe('a chave do produto', () => {
  it('nasce desligada e só liga com um valor de ligar', () => {
    for (const v of [undefined, '', '0', 'false', 'nao']) expect(avisosAoMisterLigados({ AVISOS_AO_MISTER: v })).toBe(false);
    expect(avisosAoMisterLigados({ AVISOS_AO_MISTER: ' 1 ' })).toBe(true);
  });

  it('o pedido do clique só leva a permissão a mais quando alguém a põe', () => {
    const d = { volta: 'https://x/v', estado: 'e', desafio: 'd', incluir99: false, contaNome: 'Conta', contaCnpj: null, contaEmail: 'a@b.test' };
    expect(corpoDoPedido(d).scope).toBe('clientes.ler pedidos.ler clientes.telefone.ler');
    expect(corpoDoPedido({ ...d, opcionais: [PERMISSAO_DO_MISTER] }).scope).toBe(`clientes.ler pedidos.ler clientes.telefone.ler ${PERMISSAO_DO_MISTER}`);
  });
});

describe('o corpo', () => {
  it('a campanha que espera, só em fatos, do jeito do contrato', () => {
    const p = pedido('00000000-0000-4000-8000-0000000000a1', 5);
    const corpo = proposta(p);
    expect(problemaDaProposta(corpo)).toBeNull();
    const lido = { lido_em: AGORA.toISOString(), fonte: 'campanhas' };
    expect(corpo).toEqual({
      numero: 'cast-1',
      chave: 'regemcast/campanha/00000000-0000-4000-8000-0000000000a1',
      tipo: 'campanha.espera_aprovacao',
      versao_do_tipo: 1,
      origem: { produto: 'regemcast', regra: 'campanha_pronta_sem_aprovacao' },
      empresa: EMPRESA,
      fatos: [
        { fato: 'campanha_nome', valor: 'Combo da sexta', ...lido },
        { fato: 'pessoas', valor: 340, ...lido },
        { fato: 'custo_estimado_centavos', valor: 2_380, ...lido },
        { fato: 'desde', valor: p.criadoEm.toISOString(), ...lido },
        { fato: 'vence_em', valor: p.venceEm.toISOString(), ...lido },
      ],
      opcoes: [
        { id: 'abrir', recomendada: true, efeito: 'aprovar_no_regemcast', nivel: 'so_na_tela' },
        { id: 'deixar', efeito: 'nenhum', nivel: 'propor' },
      ],
      se_ninguem_decidir: 'nao_sai',
      urgencia_sugerida: 'hoje',
      vence_em: p.venceEm.toISOString(),
    });
  });

  it('o custo só vai em real e inteiro; sem ele, o aviso vale do mesmo jeito', () => {
    for (const o of [{ moeda: 'USD' }, { moeda: null }, { custoCentavos: null }, { custoCentavos: 10.5 }, { custoCentavos: 100_000_000_01 }]) {
      const corpo = proposta(pedido('p', 5, o));
      expect(corpo.fatos.map((f) => f.fato)).toEqual(['campanha_nome', 'pessoas', 'desde', 'vence_em']);
      expect(problemaDaProposta(corpo)).toBeNull();
    }
    expect(proposta(pedido('p', 5, { custoCentavos: 0 })).fatos[2]).toMatchObject({ fato: 'custo_estimado_centavos', valor: 0 });
  });

  it('o pedido sem o número de pessoas não vira um número inventado: o corpo é recusado aqui', () => {
    expect(problemaDaProposta(proposta(pedido('p', 5, { pessoas: NaN })))).toContain('fatos[1]');
  });

  it.each([
    ['Sexta em dobro "só hoje"', 'Sexta em dobro só hoje'],
    ['Peça em https://loja.exemplo/c?x=1 já', 'Peça em já'],
    ['Veja loja.com.br/promo agora', 'Veja agora'],
    ['Ligue (21) 99999-0000 hoje', 'Ligue hoje'],
    ['Fale com dono@loja.exemplo', 'Fale com'],
    ['Combo\u200b da\nsexta', 'Combo da sexta'],
    ['+55 21 99999-0000', 'Campanha'],
    ['', 'Campanha'],
    ['Combo 2 por 1 até 22h', 'Combo 2 por 1 até 22h'],
  ])('o nome %j vira %j', (nome, esperado) => {
    expect(nomeDaCampanha(nome)).toBe(esperado);
    expect(problemaDaProposta(proposta(pedido('p', 5, { nome })))).toBeNull();
  });

  it('o nome comprido é cortado em 60 letras, sem partir um símbolo', () => {
    expect([...nomeDaCampanha('🍔'.repeat(80))]).toHaveLength(60);
    expect(problemaDaProposta(proposta(pedido('p', 5, { nome: 'x'.repeat(500) })))).toBeNull();
  });
});

describe('a assinatura', () => {
  it('confere com o segredo da ligação, sobre o texto que vai, e só sobre ele', () => {
    const texto = JSON.stringify(proposta(pedido('p', 5)));
    const cab = assinarEnvio(LIGACAO, 'cast-1', texto, AGORA);
    expect(cab['webhook-id']).toBe('cast-1');
    expect(conferirAviso(SEGREDO, cab, texto, AGORA)).toBe(true);
    expect(conferirAviso(SEGREDO, cab, texto.replace('340', '341'), AGORA)).toBe(false);
  });

  it('o token do console não assina', () => {
    expect(() => assinarEnvio('rgm_it_token_de_teste', 'cast-1', '{}', AGORA)).toThrow(TypeError);
  });
});

describe('o estado guardado', () => {
  it('torto ou ausente = vazio; o certo volta igual', () => {
    for (const v of [null, undefined, 'x', [], { lojas: 3, abertas: [] }, { abertas: { a: { loja: 1 } }, lojas: { x: { esperarAte: AGORA.toISOString() } } }]) {
      expect(lerEstadoDoMister(v)).toEqual({ lojas: {}, abertas: {} });
    }
    const certo: EstadoDoMister = {
      lojas: { [EMPRESA]: { ligadaEm: LIGADA_EM.toISOString(), parado: { motivo: 'ligacao-suspensa', em: AGORA.toISOString() } } },
      abertas: { [chaveDoPedido('1')]: { loja: EMPRESA, desde: antes(5).toISOString(), enviadaEm: null } },
    };
    expect(lerEstadoDoMister({ ...certo, vez: 'x', vezAte: AGORA.toISOString() })).toEqual(certo);
  });
});

describe('os passos da volta', () => {
  const aberta = (min: number, o: Partial<Aberta> = {}): Aberta => ({ loja: EMPRESA, desde: antes(min).toISOString(), enviadaEm: antes(min).toISOString(), ...o });
  const passos = (pedidos: PedidoParaOMister[], o: { abertas?: Record<string, Aberta>; lojas?: EstadoDoMister['lojas']; conexao?: ConexaoDoMister | null } = {}) =>
    passosDaVolta({
      conexao: o.conexao === undefined ? conexao() : o.conexao,
      estado: { lojas: o.lojas ?? {}, abertas: Object.fromEntries(Object.entries(o.abertas ?? {}).map(([id, a]) => [chaveDoPedido(id), a])) },
      pedidos,
      agora: AGORA,
    }).map((p) => `${p.faz}${p.faz === 'encerrar' ? ` ${p.motivo}` : ''} ${p.chave.split('/').pop()}`);

  it('manda logo que o pedido nasce, do mais antigo ao mais novo', () => {
    expect(passos([pedido('b', 0), pedido('a', 30)])).toEqual(['mandar a', 'mandar b']);
  });

  it('repete só depois de uma hora; o que não se sabe se entrou vai de novo na volta seguinte', () => {
    expect(passos([pedido('a', 90)], { abertas: { a: aberta(59) } })).toEqual([]);
    expect(passos([pedido('a', 90)], { abertas: { a: aberta(60) } })).toEqual(['mandar a']);
    expect(passos([pedido('a', 90)], { abertas: { a: aberta(1, { enviadaEm: null }) } })).toEqual(['mandar a']);
  });

  it('encerra como resolvido o que foi aprovado, e como cancelado o resto; o encerrar vem antes', () => {
    for (const situacao of ['aprovado', 'executando', 'executado', 'falhou']) {
      expect(passos([pedido('a', 30, { situacao }), pedido('b', 0)], { abertas: { a: aberta(30) } })).toEqual(['encerrar resolvido a', 'mandar b']);
    }
    for (const situacao of ['recusado', 'vencido', 'cancelado']) expect(passos([pedido('a', 30, { situacao })], { abertas: { a: aberta(30) } })).toEqual(['encerrar cancelado a']);
    expect(passos([], { abertas: { a: aberta(30) } })).toEqual(['encerrar cancelado a']);
  });

  it('o prazo que acabou encerra, mesmo antes de a rotina da aprovação marcar', () => {
    expect(situacaoDoPedido(pedido('a', 24 * H - 1), AGORA)).toBe('espera');
    expect(passos([pedido('a', 24 * H)], { abertas: { a: aberta(10) } })).toEqual(['encerrar cancelado a']);
    expect(passos([pedido('a', 24 * H)])).toEqual([]);
  });

  it('o recusado pelo Regem não vai de novo, mas é encerrado quando acaba', () => {
    const abertas = { a: aberta(90, { recusada: true }) };
    expect(passos([pedido('a', 90)], { abertas })).toEqual([]);
    expect(passos([pedido('a', 90, { situacao: 'aprovado' })], { abertas })).toEqual(['encerrar resolvido a']);
  });

  it('no máximo 20 abertas; as que já estão abertas seguem repetindo', () => {
    const muitos = Array.from({ length: 22 }, (_, i) => pedido(`p${String(i).padStart(2, '0')}`, 100 - i));
    expect(passos(muitos)).toHaveLength(20);
    const abertas = Object.fromEntries(muitos.slice(0, 20).map((p) => [p.id, aberta(61)]));
    expect(passos(muitos, { abertas })).toEqual(muitos.slice(0, 20).map((p) => `mandar ${p.id}`));
  });

  it('sem a permissão, pela chave do console, parada ou desligada: nada sai, e o que estava aberto é esquecido', () => {
    const abertas = { a: aberta(90) };
    const parado = { [EMPRESA]: { ligadaEm: LIGADA_EM.toISOString(), parado: { motivo: 'permissao-retirada' as const, em: AGORA.toISOString() } } };
    for (const o of [{ conexao: conexao({ escopos: ['clientes.ler'] }) }, { conexao: conexao({ origem: 'chave' }) }, { conexao: null }, { lojas: parado }]) {
      expect(passos([pedido('b', 0)], o)).toEqual([]);
      expect(passos([pedido('b', 0)], { ...o, abertas })).toEqual(['esquecer a']);
    }
    // o clique novo tira a parada
    expect(passos([pedido('b', 0)], { lojas: parado, conexao: conexao({ ligadaEm: AGORA }) })).toEqual(['mandar b']);
  });

  it('espera o que o Regem pediu, também para encerrar', () => {
    const esperando = (min: number) => ({ [EMPRESA]: { ligadaEm: LIGADA_EM.toISOString(), esperarAte: antes(min).toISOString() } });
    expect(passos([pedido('b', 0)], { abertas: { a: aberta(90) }, lojas: esperando(-1) })).toEqual([]);
    expect(passos([pedido('b', 0)], { abertas: { a: aberta(90) }, lojas: esperando(0) })).toEqual(['encerrar cancelado a', 'mandar b']);
  });

  it('a conta passou a outra empresa do Regem: esquece o da antiga e avisa a nova', () => {
    expect(passos([pedido('a', 90)], { abertas: { a: aberta(10) }, conexao: conexao({ empresaId: OUTRA_EMPRESA }) })).toEqual(['esquecer a', 'mandar a']);
  });
});

describe('a linha da tela', () => {
  it('ligados, desligados ou parados', () => {
    const nada = { lojas: {}, abertas: {} };
    const parado = (motivo: 'permissao-retirada' | 'ligacao-suspensa' | 'ligacao-invalida') => ({ lojas: { [EMPRESA]: { ligadaEm: LIGADA_EM.toISOString(), parado: { motivo, em: '' } } }, abertas: {} });
    expect(situacaoDosAvisosAoMister(conexao(), nada)).toBe('ligados');
    expect(situacaoDosAvisosAoMister(conexao({ escopos: ['clientes.ler'] }), nada)).toBe('sem_permissao');
    expect(situacaoDosAvisosAoMister(conexao(), parado('permissao-retirada'))).toBe('sem_permissao');
    expect(situacaoDosAvisosAoMister(conexao(), parado('ligacao-suspensa'))).toBe('parados');
    expect(situacaoDosAvisosAoMister(conexao(), parado('ligacao-invalida'))).toBe('parados');
    expect(situacaoDosAvisosAoMister(conexao({ ligadaEm: AGORA }), parado('ligacao-suspensa'))).toBe('ligados');
  });
});

describe('a resposta do Regem', () => {
  const ate = (min: number) => new Date(AGORA.getTime() + min * 60_000).toISOString();

  it.each([
    [200, undefined, null, { tipo: 'ok' }],
    [401, 'ligacao-invalida', null, { tipo: 'parar', motivo: 'ligacao-invalida' }],
    [401, 'token-invalido', null, { tipo: 'token' }],
    [403, 'permissao-retirada', null, { tipo: 'parar', motivo: 'permissao-retirada' }],
    [403, 'ligacao-suspensa', null, { tipo: 'parar', motivo: 'ligacao-suspensa' }],
    [403, undefined, null, { tipo: 'esperar', ate: ate(60) }],
    [404, undefined, null, { tipo: 'esperar', ate: ate(24 * H) }],
    [404, 'nao-encontrado', null, { tipo: 'esperar', ate: ate(24 * H) }],
    [429, 'limite-de-chamadas', '900', { tipo: 'esperar', ate: ate(15) }],
    [503, undefined, 'Fri, 05 Mar 2027 17:10:00 GMT', { tipo: 'esperar', ate: ate(10) }],
    [503, undefined, null, { tipo: 'esperar', ate: ate(1) }],
    [400, 'corpo-invalido', null, { tipo: 'nao_repetir', detalhe: '400 corpo-invalido: a frase' }],
    [422, 'regra-invalida', null, { tipo: 'nao_repetir' }],
    [500, undefined, null, { tipo: 'sem_resposta' }],
    [302, undefined, null, { tipo: 'sem_resposta' }],
  ])('%s %s', (status, nome, retryAfter, esperado) => {
    const corpo = nome ? { type: `https://dmstecnologias.com/problemas/${nome}`, detail: 'a frase' } : {};
    expect(lerResposta({ status, corpo, retryAfter }, AGORA)).toMatchObject(esperado);
  });
});
