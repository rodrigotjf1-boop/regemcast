/**
 * O cadastro direto, sem convite (`CADASTRO_ABERTO`), contra o Postgres de
 * verdade: o código real (`CodigoVerificacaoService`), a auditoria real e o
 * serviço de autenticação real; a Receita e o envio do e-mail são falsos.
 *
 * O que fica provado: fechado recusa; a conta nasce como a do convite (cortesia,
 * dono com o e-mail provado); ela ocupa a vaga da semana e aparece na lista de
 * espera como convertida; sem vaga, recusa antes do código e na criação; duas
 * pessoas na última vaga não passam as duas; e-mail e CNPJ repetidos; a
 * distribuição recebe o aviso.
 *
 * Precisa de um banco DESCARTÁVEL com as migrations; sem as duas variáveis,
 * pula (o CI não tem banco): REGEMCAST_TESTE_PG_URL (como regemcast_app) e
 * REGEMCAST_TESTE_PG_SUPER (o dono do banco, só para montar e conferir).
 */
const ambiente = {
  listaEspera: { tetoSemana: 3, cadastroAberto: true, avisoEmail: 'avisos@exemplo.test' as string | undefined },
  sessao: { ttlHoras: 12, ttlAppDias: 30, segredo: 'segredo-de-teste-com-mais-de-trinta-e-dois-caracteres' },
  rede: { appUrl: 'https://cast.exemplo.test' },
};
jest.mock('../../config/env', () => ({ env: ambiente }));

import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { drizzle } from 'drizzle-orm/node-postgres';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

import { ContextoDb } from '../../db/contexto';
import * as schema from '../../db/schema';
import { AuditoriaService } from '../auditoria/auditoria.service';
import type { EmailParaEnviar, EmailService } from '../email/email.service';
import type { CnpjReceitaService } from '../seguranca/cnpj-receita.service';
import { CodigoVerificacaoService } from '../seguranca/codigo-verificacao.service';
import { ListaEsperaService } from '../lista-espera/lista-espera.service';
import { AuthService } from './auth.service';

const URL_APP = process.env.REGEMCAST_TESTE_PG_URL;
const URL_SUPER = process.env.REGEMCAST_TESTE_PG_SUPER;
const descrever = URL_APP && URL_SUPER ? describe : describe.skip;

const META = { ip: '203.0.113.7', userAgent: 'teste' };
const SENHA = 'senha forte de teste 2026';

descrever('cadastro direto contra o Postgres (CADASTRO_ABERTO)', () => {
  let poolApp: Pool;
  let poolSuper: Pool;
  let auth: AuthService;
  const enviados: EmailParaEnviar[] = [];
  /**
   * CNPJs fictícios, um por chamada: o índice único da conta vale para o banco inteiro. Um contador da rodada mais
   * um prefixo sorteado por rodada — o relógio com 2 dígitos sorteados colidia dentro do mesmo milissegundo (ERR-063).
   */
  const prefixoDaRodada = String(randomUUID().replace(/\D/g, '').slice(0, 8)).padEnd(8, '7');
  let sequencia = 0;
  const cnpjNovo = () => `${prefixoDaRodada}${String(++sequencia).padStart(6, '0')}`;
  const emailNovo = () => `pessoa-${randomUUID().slice(0, 8)}@exemplo.test`;
  const codigoDoEmail = (para: string) => {
    // O e-mail escreve o código espaçado: "Código: 123 456".
    const e = [...enviados].reverse().find((x) => x.para === para && /Código: \d{3} \d{3}/.test(x.texto));
    const m = e?.texto.match(/Código: (\d{3}) (\d{3})/);
    return m ? m[1]! + m[2]! : '';
  };
  const dados = (email: string, cnpj: string) => ({ email, nome: 'Ana Exemplo', nomeEmpresa: 'Padaria Exemplo', cnpj });

  beforeAll(() => {
    poolApp = new Pool({ connectionString: URL_APP, max: 6 });
    poolSuper = new Pool({ connectionString: URL_SUPER, max: 3 });
    const ctx = new ContextoDb(drizzle(poolApp, { schema }) as never);
    const receita = {
      exigirAtivo: jest.fn(async (bruto: string) => ({ cnpj: bruto.replace(/\D/g, ''), razaoSocial: 'PADARIA EXEMPLO LTDA', nomeFantasia: null, situacao: 'ATIVA', ativa: true })),
    } as unknown as CnpjReceitaService;
    const email = { enviar: jest.fn(async (e: EmailParaEnviar) => void enviados.push(e)) } as unknown as EmailService;
    auth = new AuthService(ctx, new JwtService({}), new AuditoriaService(ctx), receita, new CodigoVerificacaoService(ctx), email);
  });
  beforeEach(async () => {
    ambiente.listaEspera.cadastroAberto = true;
    ambiente.listaEspera.tetoSemana = 1000;
    // Uma semana limpa para cada teste: as vagas dos outros testes não contam.
    await poolSuper.query(`update lista_espera set convidada_em = now() - interval '8 days' where convidada_em > now() - interval '7 days'`);
  });
  afterAll(async () => {
    await poolApp.end();
    await poolSuper.end();
  });

  async function criarPeloCadastro(email: string, cnpj: string) {
    await auth.enviarCodigoCadastro(dados(email, cnpj));
    return auth.cadastrar({ ...dados(email, cnpj), senha: SENHA, codigo: codigoDoEmail(email) }, META);
  }

  it('fechado: a situação diz fechado e as duas rotas recusam', async () => {
    ambiente.listaEspera.cadastroAberto = false;
    await expect(auth.situacaoCadastro()).resolves.toEqual({ aberto: false, temVaga: false, proximaVagaEm: null });
    await expect(auth.enviarCodigoCadastro(dados(emailNovo(), cnpjNovo()))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      auth.cadastrar({ ...dados(emailNovo(), cnpjNovo()), senha: SENHA, codigo: '123456' }, META),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('a conta nasce como a do convite, ocupa a vaga da semana, aparece no console e a distribuição é avisada', async () => {
    const email = emailNovo();
    const cnpj = cnpjNovo();
    const r = await auth.enviarCodigoCadastro(dados(email, cnpj));
    expect(r.razaoSocial).toBe('PADARIA EXEMPLO LTDA');
    expect(enviados.at(-1)?.assunto).toContain('criar a conta');

    const sessao = await auth.cadastrar({ ...dados(email, cnpj), senha: SENHA, codigo: codigoDoEmail(email) }, META);
    expect(sessao.token).toBeTruthy();
    expect(sessao.resposta.usuario).toMatchObject({ email, papel: 'dono' });

    const conta = (await poolSuper.query('select status, cnpj, cnpj_razao_social from conta where id = $1', [sessao.resposta.conta.id])).rows[0];
    expect(conta).toMatchObject({ status: 'ativa', cnpj, cnpj_razao_social: 'PADARIA EXEMPLO LTDA' });
    const dono = (await poolSuper.query('select papel, email_verificado_em from usuario where email = $1', [email])).rows[0];
    expect(dono.papel).toBe('dono');
    expect(dono.email_verificado_em).not.toBeNull();
    const assinatura = (await poolSuper.query('select status from assinatura where conta_id = $1', [sessao.resposta.conta.id])).rows[0];
    expect(assinatura.status).toBe('cortesia');
    const naLista = (await poolSuper.query('select status, origem, conta_id, convidada_em from lista_espera where email = $1', [email])).rows[0];
    expect(naLista).toMatchObject({ status: 'convertida', origem: 'cadastro_aberto', conta_id: sessao.resposta.conta.id });
    expect(naLista.convidada_em).not.toBeNull();
    const auditada = (await poolSuper.query(`select detalhe from auditoria where conta_id = $1 and acao = 'conta.criada'`, [sessao.resposta.conta.id])).rows[0];
    expect(auditada.detalhe).toMatchObject({ origem: 'cadastro_aberto', cnpj });

    const aviso = enviados.find((e) => e.para === 'avisos@exemplo.test' && e.texto.includes(email));
    expect(aviso?.assunto).toBe('Conta nova no RegemCast: Padaria Exemplo');
    expect(aviso?.texto).toContain('pelo cadastro direto no site');

    // O código não vale duas vezes.
    await expect(
      auth.cadastrar({ ...dados(email, cnpjNovo()), senha: SENHA, codigo: codigoDoEmail(email) }, META),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('quem já tinha pedido vaga na lista de espera tem o pedido fechado pela conta', async () => {
    const email = emailNovo();
    await poolSuper.query(`insert into lista_espera (email, nome, status) values ($1, 'Ana', 'aguardando')`, [email]);
    const sessao = await criarPeloCadastro(email, cnpjNovo());
    const linhas = (await poolSuper.query('select status, conta_id from lista_espera where email = $1', [email])).rows;
    expect(linhas).toEqual([{ status: 'convertida', conta_id: sessao.resposta.conta.id }]);
  });

  it('sem vaga na semana: a situação avisa, e o código nem sai', async () => {
    ambiente.listaEspera.tetoSemana = 1;
    await criarPeloCadastro(emailNovo(), cnpjNovo());
    await expect(auth.situacaoCadastro()).resolves.toMatchObject({ aberto: true, temVaga: false });
    const antes = enviados.length;
    const erro = await auth.enviarCodigoCadastro(dados(emailNovo(), cnpjNovo())).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ConflictException);
    expect((erro as Error).message).toContain('lista de espera');
    expect(enviados.length).toBe(antes);
  });

  it('a última vaga: duas pessoas com o código na mão, só uma conta nasce', async () => {
    ambiente.listaEspera.tetoSemana = 1;
    const [a, b] = [emailNovo(), emailNovo()];
    const [ca, cb] = [cnpjNovo(), cnpjNovo()];
    expect(ca).not.toBe(cb);
    await auth.enviarCodigoCadastro(dados(a, ca));
    await auth.enviarCodigoCadastro(dados(b, cb));
    const resultados = await Promise.allSettled([
      auth.cadastrar({ ...dados(a, ca), senha: SENHA, codigo: codigoDoEmail(a) }, META),
      auth.cadastrar({ ...dados(b, cb), senha: SENHA, codigo: codigoDoEmail(b) }, META),
    ]);
    expect(resultados.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const recusa = resultados.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(recusa.reason).toBeInstanceOf(ConflictException);
    expect(String(recusa.reason.message)).toContain('vagas');
  });

  it('a última vaga sendo usada por um convite do console: o cadastro ESPERA a trava e depois recusa (V45)', async () => {
    ambiente.listaEspera.tetoSemana = 1;
    const email = emailNovo();
    const cnpj = cnpjNovo();
    await auth.enviarCodigoCadastro(dados(email, cnpj));
    // Outra conexão faz o que a emissão de convite faz: pega a trava e ocupa a vaga, ainda sem confirmar.
    const console = await poolSuper.connect();
    try {
      await console.query('begin');
      const pid = (await console.query('select pg_backend_pid() as pid')).rows[0].pid as number;
      await console.query(`select pg_advisory_xact_lock(hashtext('regemcast.lista_espera.convite'))`);
      await console.query(`insert into lista_espera (email, nome, status, convidada_em) values ($1, 'Convidado', 'convidada', now())`, [emailNovo()]);

      const cadastro = auth.cadastrar({ ...dados(email, cnpj), senha: SENHA, codigo: codigoDoEmail(email) }, META);
      const resultado = cadastro.then(() => 'criou', (e: Error) => e);
      let parada = false;
      for (let i = 0; i < 100 && !parada; i++) {
        await new Promise((r) => setTimeout(r, 50));
        const r = await poolSuper.query('select count(*)::int as n from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid]);
        parada = r.rows[0].n > 0;
      }
      expect(parada).toBe(true);
      await console.query('commit');

      const fim = await resultado;
      expect(fim).toBeInstanceOf(ConflictException);
      expect(String((fim as Error).message)).toContain('vagas');
    } finally {
      await console.query('rollback').catch(() => undefined);
      console.release();
    }
    expect((await poolSuper.query('select count(*)::int as n from usuario where email = $1', [email])).rows[0].n).toBe(0);
  });

  it('e-mail que já tem conta e CNPJ repetido: recusa com a frase, sem criar nada', async () => {
    const email = emailNovo();
    const cnpj = cnpjNovo();
    await criarPeloCadastro(email, cnpj);

    // CNPJ repetido: antes do código.
    await expect(auth.enviarCodigoCadastro(dados(emailNovo(), cnpj))).rejects.toThrow('Já existe uma conta no Regemcast com este CNPJ');

    // E-mail repetido: o código prova que é a mesma pessoa, e aí a recusa diz. (O código seguinte para o mesmo
    // e-mail só sai depois de 60 s: o tempo passa no banco.)
    await poolSuper.query(`update codigo_verificacao set criado_em = criado_em - interval '2 minutes' where email = $1`, [email]);
    await auth.enviarCodigoCadastro(dados(email, cnpjNovo()));
    await expect(
      auth.cadastrar({ ...dados(email, cnpjNovo()), senha: SENHA, codigo: codigoDoEmail(email) }, META),
    ).rejects.toThrow('Já existe uma conta com este e-mail');
    const contas = (await poolSuper.query('select count(*)::int as n from usuario where email = $1', [email])).rows[0].n;
    expect(contas).toBe(1);
  });

  it('pedido de vaga na lista de espera: a distribuição é avisada uma vez (o repetido não avisa)', async () => {
    const ctx = new ContextoDb(drizzle(poolApp, { schema }) as never);
    const email = { enviar: jest.fn(async (e: EmailParaEnviar) => void enviados.push(e)) } as unknown as EmailService;
    const lista = new ListaEsperaService(ctx, new AuditoriaService(ctx), email);
    const quem = emailNovo();
    const pedido = { nome: 'Bia Exemplo', email: quem, empresa: 'Mercado Exemplo', telefone: '21 96000-0001' };
    await lista.cadastrar(pedido, META);
    await lista.cadastrar(pedido, META);
    const avisos = enviados.filter((e) => e.para === 'avisos@exemplo.test' && e.texto.includes(quem));
    expect(avisos).toHaveLength(1);
    expect(avisos[0]?.assunto).toBe('Pedido de acesso ao RegemCast: Mercado Exemplo');
    expect(avisos[0]?.texto).toContain('5521960000001');
  });

  it('sem AVISO_DISTRIBUICAO_EMAIL, nenhum aviso sai (e a conta nasce)', async () => {
    ambiente.listaEspera.avisoEmail = undefined;
    try {
      const email = emailNovo();
      await criarPeloCadastro(email, cnpjNovo());
      expect(enviados.some((e) => e.para === 'avisos@exemplo.test' && e.texto.includes(email))).toBe(false);
    } finally {
      ambiente.listaEspera.avisoEmail = 'avisos@exemplo.test';
    }
  });
});
