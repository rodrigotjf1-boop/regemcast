'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';

import { IconeCheck, IconeEscudo, IconeVoltar } from '@/components/app/icones';
import { LayoutAcesso } from '@/components/app/layout-acesso';
import { Alerta } from '@/components/ui/alerta';
import { Button } from '@/components/ui/button';
import { Esqueleto } from '@/components/ui/esqueleto';
import { AjudaCampo, Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { mensagemDoErro } from '@/lib/api';
import { formatarCnpj, limparCnpj } from '@/lib/cnpj';
import { AJUDA_SENHA, SENHA_MINIMO, erroDaSenha } from '@/lib/senha';
import { auth } from '@/lib/servicos';
import type { SituacaoDoCadastro } from '@/lib/tipos';

const EMAIL_VALIDO = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Cadastro direto, sem convite (quando a distribuição liga `CADASTRO_ABERTO`).
 * O mesmo cuidado do convite, em dois passos:
 *
 * 1. **Dados** — e-mail, empresa com o CNPJ e a senha. Ao continuar, o servidor
 *    confere o CNPJ na Receita (ativo e sem conta aqui) e manda o código.
 * 2. **Código** — prova que o e-mail é de quem cria a conta. Só então ela existe.
 *
 * Fechado, a tela leva à lista de espera. Sem vaga na semana (o limite de
 * clientes novos da Meta), diz isso e aponta a lista de espera.
 */
export default function Cadastro() {
  const router = useRouter();
  const [situacao, setSituacao] = useState<SituacaoDoCadastro | null>(null);
  const [erroSituacao, setErroSituacao] = useState<string | null>(null);

  const [passo, setPasso] = useState<'dados' | 'codigo'>('dados');
  const [email, setEmail] = useState('');
  const [cnpj, setCnpj] = useState('');
  const [empresa, setEmpresa] = useState('');
  const [nome, setNome] = useState('');
  const [senha, setSenha] = useState('');
  const [confirmacao, setConfirmacao] = useState('');
  const [codigo, setCodigo] = useState('');
  const [emailMascarado, setEmailMascarado] = useState('');
  const [razaoSocial, setRazaoSocial] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    let vivo = true;
    auth
      .situacaoCadastro()
      .then((s) => {
        if (!vivo) return;
        // Fechado: o caminho é a lista de espera, sem passar por uma tela que só diria isso.
        if (!s.aberto) router.replace('/lista-espera');
        else setSituacao(s);
      })
      .catch((e) => vivo && setErroSituacao(mensagemDoErro(e)));
    return () => {
      vivo = false;
    };
  }, [router]);

  const dados = () => ({ email: email.trim().toLowerCase(), nome: nome.trim(), nomeEmpresa: empresa.trim(), cnpj: limparCnpj(cnpj) });

  async function continuar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (enviando) return;
    setErro(null);
    if (!EMAIL_VALIDO.test(email.trim())) return setErro('Informe um e-mail válido, como maria@empresa.com.br.');
    if (limparCnpj(cnpj).length !== 14) return setErro('Informe o CNPJ completo, com 14 caracteres.');
    if (empresa.trim().length < 2) return setErro('Informe o nome da empresa.');
    if (nome.trim().length < 2) return setErro('Informe o seu nome.');
    // Mesma regra do servidor (lib/senha.ts): barrar aqui evita pedir o código para um cadastro que voltaria 400.
    const problema = erroDaSenha(senha);
    if (problema) return setErro(problema);
    if (senha !== confirmacao) return setErro('As duas senhas precisam ser iguais.');

    setEnviando(true);
    try {
      const r = await auth.codigoCadastro(dados());
      setEmailMascarado(r.emailMascarado);
      setRazaoSocial(r.razaoSocial);
      setPasso('codigo');
    } catch (falha) {
      setErro(mensagemDoErro(falha));
    } finally {
      setEnviando(false);
    }
  }

  async function criarConta(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (enviando) return;
    setErro(null);
    setAviso(null);
    setEnviando(true);
    try {
      await auth.cadastrar({ ...dados(), senha, codigo });
      router.replace('/painel');
    } catch (falha) {
      setErro(mensagemDoErro(falha));
      setEnviando(false);
    }
  }

  async function reenviar() {
    setErro(null);
    setAviso(null);
    try {
      const r = await auth.codigoCadastro(dados());
      setAviso(`Enviamos um código novo para ${r.emailMascarado}.`);
    } catch (falha) {
      setErro(mensagemDoErro(falha));
    }
  }

  const irParaALista = (
    <Link href="/lista-espera">
      <Button variante="secundario">Ir para a lista de espera</Button>
    </Link>
  );

  if (erroSituacao) {
    return (
      <LayoutAcesso titulo="Criar sua conta" descricao="Não consegui abrir o cadastro agora.">
        <div className="space-y-4">
          <Alerta>{erroSituacao}</Alerta>
          {irParaALista}
        </div>
      </LayoutAcesso>
    );
  }

  if (!situacao) {
    return (
      <LayoutAcesso titulo="Criar sua conta" descricao="Um instante…">
        <div role="status" aria-label="Abrindo o cadastro" className="space-y-4">
          {[0, 1, 2].map((i) => (
            <div key={i} className="space-y-2">
              <Esqueleto className="h-3.5 w-28" />
              <Esqueleto className="h-10 w-full" />
            </div>
          ))}
        </div>
      </LayoutAcesso>
    );
  }

  if (!situacao.temVaga) {
    const quando = situacao.proximaVagaEm
      ? ` A próxima abre em ${new Date(situacao.proximaVagaEm).toLocaleDateString('pt-BR')}.`
      : '';
    return (
      <LayoutAcesso
        titulo="As vagas desta semana acabaram"
        descricao={`A Meta limita quantas empresas novas entram por semana.${quando} Deixe o seu contato na lista de espera e avisamos você por e-mail.`}
      >
        {irParaALista}
      </LayoutAcesso>
    );
  }

  if (passo === 'codigo') {
    return (
      <LayoutAcesso
        titulo="Confirme o seu e-mail"
        descricao={`Enviamos um código de 6 dígitos para ${emailMascarado}. Ele vale por 10 minutos.`}
      >
        <form onSubmit={criarConta} noValidate className="space-y-5">
          <div className="flex items-center gap-3 rounded-xl bg-acento-suave p-3 text-sm text-acento-forte">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-acento text-acento-contraste">
              <IconeEscudo className="h-5 w-5" />
            </span>
            Este e-mail será o seu login. Confirmar agora garante que só você entra nele.
          </div>

          {razaoSocial ? (
            <p className="flex items-start gap-1.5 break-words text-sm text-sucesso">
              <IconeCheck className="mt-0.5 h-4 w-4 shrink-0" /> CNPJ ativo: {razaoSocial}
            </p>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="codigo">Código</Label>
            <Input
              id="codigo"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={7}
              value={codigo}
              onChange={(e) => setCodigo(e.target.value)}
              placeholder="000 000"
              className="h-12 text-center font-mono text-xl tracking-[0.35em]"
              autoFocus
              required
              invalido={Boolean(erro)}
            />
          </div>

          {erro ? <Alerta>{erro}</Alerta> : null}
          {aviso ? <Alerta tom="sucesso">{aviso}</Alerta> : null}

          <Button type="submit" larguraTotal carregando={enviando} className="h-11">
            {enviando ? 'Criando sua conta…' : 'Criar conta e entrar'}
          </Button>

          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <button
              type="button"
              onClick={() => {
                setPasso('dados');
                setCodigo('');
                setErro(null);
                setAviso(null);
              }}
              className="inline-flex items-center gap-1.5 text-tinta-suave hover:text-tinta"
            >
              <IconeVoltar className="h-4 w-4" />
              Voltar aos dados
            </button>
            <Button variante="discreto" tamanho="sm" onClick={() => void reenviar()}>
              Reenviar código
            </Button>
          </div>
        </form>
      </LayoutAcesso>
    );
  }

  return (
    <LayoutAcesso
      titulo="Criar sua conta"
      descricao="Os dados da empresa e a sua senha. Depois, enviamos um código para confirmar o seu e-mail."
      rodape={
        <>
          Já tem conta?{' '}
          <Link
            href="/entrar"
            className="font-medium text-acento-forte underline decoration-acento decoration-2 underline-offset-4 hover:decoration-4"
          >
            Entrar
          </Link>
        </>
      }
    >
      <form onSubmit={continuar} noValidate className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="email">E-mail</Label>
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-describedby="ajuda-email"
          />
          <AjudaCampo id="ajuda-email">Este será o seu login. Enviamos um código para confirmar.</AjudaCampo>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="cnpj">CNPJ da empresa</Label>
          <Input
            id="cnpj"
            inputMode="text"
            autoComplete="off"
            value={cnpj}
            onChange={(e) => setCnpj(formatarCnpj(e.target.value))}
            placeholder="00.000.000/0000-00"
            className="font-mono"
            aria-describedby="ajuda-cnpj"
          />
          <AjudaCampo id="ajuda-cnpj">Conferimos na Receita ao continuar: o CNPJ precisa estar ativo.</AjudaCampo>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="empresa">Nome da empresa</Label>
            <Input
              id="empresa"
              name="empresa"
              autoComplete="organization"
              required
              value={empresa}
              onChange={(e) => setEmpresa(e.target.value)}
              placeholder="Como aparece para a equipe"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="nome">Seu nome</Label>
            <Input id="nome" name="nome" autoComplete="name" required value={nome} onChange={(e) => setNome(e.target.value)} />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="senha">Senha</Label>
            <Input
              id="senha"
              name="senha"
              type="password"
              autoComplete="new-password"
              required
              minLength={SENHA_MINIMO}
              value={senha}
              onChange={(e) => setSenha(e.target.value)}
              aria-describedby="ajuda-senha"
            />
            <AjudaCampo id="ajuda-senha">{AJUDA_SENHA}</AjudaCampo>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="confirmacao">Repita a senha</Label>
            <Input
              id="confirmacao"
              name="confirmacao"
              type="password"
              autoComplete="new-password"
              required
              value={confirmacao}
              onChange={(e) => setConfirmacao(e.target.value)}
              invalido={Boolean(confirmacao) && confirmacao !== senha}
            />
          </div>
        </div>

        {erro ? <Alerta>{erro}</Alerta> : null}

        <Button type="submit" larguraTotal carregando={enviando} className="h-11">
          {enviando ? 'Conferindo o CNPJ…' : 'Continuar'}
        </Button>
      </form>
    </LayoutAcesso>
  );
}
