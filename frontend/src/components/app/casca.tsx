'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type JSX, type ReactNode } from 'react';

import {
  IconeBalao,
  IconeCampanha,
  IconeCartao,
  IconeContatos,
  IconeConta,
  IconeConversa,
  IconeEscudo,
  IconeFechar,
  IconeIntegracao,
  IconeMenu,
  IconeModelo,
  IconePainel,
  IconeSair,
} from '@/components/app/icones';
import { useSessao } from '@/components/app/sessao';
import { Logotipo } from '@/components/marca/logotipo';
import { cn } from '@/lib/cn';
import { formatarNumero, percentual } from '@/lib/formato';
import { conta } from '@/lib/servicos';
import type { ResumoConta } from '@/lib/tipos';
import { useCarga } from '@/lib/use-carga';

/**
 * A casca do app: barra lateral escura + área de trabalho.
 *
 * **Por que lateral, e não barra no topo.** Barra no topo cabe cinco seções e
 * acaba; a lateral cresce sem apertar ninguém, e é o formato que a pessoa
 * reconhece de software de gestão. Ela também carrega a MARCA: ameixa com lima,
 * nos dois temas, é o que faz o produto parecer ele mesmo em qualquer tela.
 *
 * **O consumo do plano mora aqui.** É a pergunta que o cliente de disparo faz
 * o tempo todo ("quanto ainda posso enviar?"), então fica à vista em toda tela.
 * Se a leitura falhar, o bloco some — um "0 de 0" inventado seria pior.
 *
 * No celular vira uma barra no topo com botão de menu, e a lateral abre por
 * cima do conteúdo. Fecha no Esc, no clique fora e ao trocar de tela.
 */

interface ItemDoMenu {
  href: string;
  rotulo: string;
  Icone: (p: { className?: string }) => JSX.Element;
  /**
   * Só aparece com conversas ligadas (coexistência com "sim"). É conveniência:
   * a rota recusa no servidor do mesmo jeito.
   */
  soComConversas?: boolean;
  /** O número ao lado do rótulo, lido do resumo da conta (os pedidos de disparo esperando aprovação). */
  contador?: (resumo: ResumoConta | null) => number;
}

/** O item aceso é o de caminho mais longo que casa com a página: em "Para aprovar", "Campanhas" não acende junto. */
function itemAtivo(caminho: string, hrefs: readonly string[]): string | null {
  const casam = hrefs.filter((h) => caminho === h || caminho.startsWith(h + '/'));
  return casam.sort((a, b) => b.length - a.length)[0] ?? null;
}

const SECOES: Array<{ titulo: string; itens: ItemDoMenu[] }> = [
  {
    titulo: 'Operação',
    itens: [
      { href: '/painel', rotulo: 'Painel', Icone: IconePainel },
      { href: '/conversas', rotulo: 'Conversas', Icone: IconeBalao, soComConversas: true },
      { href: '/modelos', rotulo: 'Modelos', Icone: IconeModelo },
      { href: '/contatos', rotulo: 'Contatos', Icone: IconeContatos },
      { href: '/campanhas', rotulo: 'Campanhas', Icone: IconeCampanha },
      // Os disparos que outro produto da DMS pediu (Hub DMS, F5 parte B). Qualquer pessoa da conta vê; quem aprova é
      // conferido no servidor.
      { href: '/campanhas/para-aprovar', rotulo: 'Para aprovar', Icone: IconeEscudo, contador: (r) => r?.aprovacoesEsperando ?? 0 },
    ],
  },
  {
    titulo: 'Configuração',
    itens: [
      { href: '/whatsapp', rotulo: 'WhatsApp', Icone: IconeConversa },
      { href: '/integracoes', rotulo: 'Integrações', Icone: IconeIntegracao },
      { href: '/plano', rotulo: 'Plano e pagamento', Icone: IconeCartao },
      { href: '/conta', rotulo: 'Conta e usuários', Icone: IconeConta },
    ],
  },
  {
    titulo: 'Ajuda',
    itens: [{ href: '/regras', rotulo: 'Regras', Icone: IconeEscudo }],
  },
];

/** Iniciais para o avatar. Duas no máximo — três já viram borrão. */
function iniciais(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  if (!partes.length) return '?';
  if (partes.length === 1) return partes[0].slice(0, 2).toUpperCase();
  return (partes[0][0] + partes[partes.length - 1][0]).toUpperCase();
}

export function Casca({ children }: { children: ReactNode }) {
  const caminho = usePathname();
  const [aberta, setAberta] = useState(false);

  // Trocou de tela: a gaveta fecha sozinha.
  useEffect(() => setAberta(false), [caminho]);

  useEffect(() => {
    if (!aberta) return;
    const naTecla = (e: KeyboardEvent) => e.key === 'Escape' && setAberta(false);
    document.addEventListener('keydown', naTecla);
    // A página de trás não rola enquanto a gaveta está aberta.
    const antes = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', naTecla);
      document.body.style.overflow = antes;
    };
  }, [aberta]);

  return (
    <div className="min-h-screen lg:pl-72">
      {/* Barra do celular */}
      <div className="sticky top-0 z-40 flex items-center justify-between gap-3 border-b border-lateral-borda bg-lateral px-4 py-2.5 lg:hidden">
        <Link href="/painel" aria-label="RegemCast — ir para o painel">
          <Logotipo sobreEscuro animado />
        </Link>
        <button
          type="button"
          onClick={() => setAberta(true)}
          aria-expanded={aberta}
          aria-controls="navegacao-lateral"
          className="grid h-10 w-10 place-items-center rounded-xl text-lateral-tinta transition-colors hover:bg-white/10"
        >
          <IconeMenu className="h-5 w-5" />
          <span className="sr-only">Abrir menu</span>
        </button>
      </div>

      {/* Fundo escurecido da gaveta, só no celular */}
      <div
        aria-hidden="true"
        onClick={() => setAberta(false)}
        className={cn(
          'fixed inset-0 z-40 bg-lateral/60 backdrop-blur-sm transition-opacity lg:hidden',
          aberta ? 'opacity-100' : 'pointer-events-none opacity-0',
        )}
      />

      <aside
        id="navegacao-lateral"
        className={cn(
          'fixed inset-y-0 left-0 z-50 flex w-72 flex-col overflow-y-auto overflow-x-hidden bg-lateral text-lateral-tinta',
          'transition-[transform,visibility] duration-300 ease-out lg:visible lg:translate-x-0',
          // Fechada no celular, sai também do Tab: fora da tela não é o mesmo
          // que fora do foco.
          aberta ? 'visible translate-x-0 shadow-flutuante' : 'invisible -translate-x-full',
        )}
      >
        <Lateral aoFechar={() => setAberta(false)} caminho={caminho} />
      </aside>

      <div className="relative isolate">
        {/* Luz de marca no alto da área de trabalho. Decorativa. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-80 overflow-hidden"
        >
          <div className="anima-aurora absolute -top-40 right-[-10%] h-96 w-[36rem] rounded-full bg-acento/[0.12] blur-3xl" />
          <div className="anima-aurora absolute -top-48 left-[10%] h-80 w-[28rem] rounded-full bg-realce/[0.10] blur-3xl [animation-delay:-7s]" />
        </div>

        <main
          id="conteudo"
          className="mx-auto w-full max-w-conteudo px-4 py-6 sm:px-6 sm:py-8 lg:px-10 lg:py-10"
        >
          {children}
        </main>
      </div>
    </div>
  );
}

function Lateral({ aoFechar, caminho }: { aoFechar: () => void; caminho: string }) {
  const { sessao, sair } = useSessao();
  const [saindo, setSaindo] = useState(false);
  const aceso = itemAtivo(caminho, SECOES.flatMap((s) => s.itens.map((i) => i.href)));
  const ativo = (href: string) => href === aceso;
  const resumo = useResumoDaConta();
  const visivel = (item: ItemDoMenu) => !item.soComConversas || resumo?.conversasHabilitadas === true;

  return (
    <>
      {/* Brilho de fundo da lateral */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -left-24 -top-24 h-72 w-72 rounded-full bg-acento/10 blur-3xl"
      />
      <div aria-hidden="true" className="fundo-pontos-claro pointer-events-none absolute inset-0 opacity-60" />

      <div className="relative flex items-center justify-between px-5 pb-3 pt-4">
        <Link href="/painel" aria-label="RegemCast — ir para o painel" className="rounded-lg">
          <Logotipo sobreEscuro animado />
        </Link>
        <button
          type="button"
          onClick={aoFechar}
          className="grid h-9 w-9 place-items-center rounded-lg text-lateral-suave hover:bg-white/10 hover:text-lateral-tinta lg:hidden"
        >
          <IconeFechar className="h-5 w-5" />
          <span className="sr-only">Fechar menu</span>
        </button>
      </div>

      <div className="relative mx-4 mb-2 rounded-xl border border-lateral-borda bg-lateral-2/70 px-3 py-2.5">
        <p className="truncate text-sm font-semibold text-lateral-tinta">{sessao.conta.nome}</p>
        <p className="flex items-center gap-1.5 text-xs text-lateral-suave">
          <span className="h-1.5 w-1.5 rounded-full bg-acento" aria-hidden="true" />
          {sessao.usuario.papel === 'dono' ? 'Dono da conta' : 'Operador'}
        </p>
      </div>

      <nav aria-label="Seções" className="relative flex-1 px-3 py-1">
        {SECOES.map((secao) => (
          <div key={secao.titulo} className="mb-2">
            <p className="px-3 pb-1.5 pt-2 text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-lateral-suave/80">
              {secao.titulo}
            </p>
            <ul className="space-y-0.5">
              {secao.itens.filter(visivel).map(({ href, rotulo, Icone, contador }) => {
                const estaAtivo = ativo(href);
                const quantos = contador ? contador(resumo) : 0;
                return (
                  <li key={href}>
                    <Link
                      href={href}
                      aria-current={estaAtivo ? 'page' : undefined}
                      className={cn(
                        'group relative flex h-10 items-center gap-3 rounded-xl px-3 text-sm font-medium transition-all duration-200',
                        estaAtivo
                          ? 'bg-acento text-acento-contraste shadow-brilho'
                          : 'text-lateral-suave hover:translate-x-0.5 hover:bg-white/[0.07] hover:text-lateral-tinta',
                      )}
                    >
                      <Icone
                        className={cn(
                          'h-5 w-5 shrink-0 transition-transform duration-200',
                          estaAtivo ? '' : 'group-hover:scale-110',
                        )}
                      />
                      <span className="min-w-0 flex-1 truncate">{rotulo}</span>
                      {quantos > 0 ? (
                        <span
                          className={cn(
                            'numerico grid h-5 min-w-[1.25rem] shrink-0 place-items-center rounded-full px-1.5 text-[0.7rem] font-bold',
                            estaAtivo ? 'bg-acento-contraste text-acento' : 'bg-acento text-acento-contraste',
                          )}
                        >
                          {quantos}
                          <span className="sr-only"> {quantos === 1 ? 'pedido esperando' : 'pedidos esperando'}</span>
                        </span>
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <ConsumoLateral dados={resumo} />

      <div className="relative border-t border-lateral-borda p-3">
        <div className="flex items-center gap-3 rounded-xl px-2 py-2">
          <span
            aria-hidden="true"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-gradient-to-br from-acento to-realce font-mono text-xs font-bold text-acento-contraste"
          >
            {iniciais(sessao.usuario.nome)}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-lateral-tinta">{sessao.usuario.nome}</p>
            <p className="truncate text-xs text-lateral-suave">{sessao.usuario.email}</p>
          </div>
          <button
            type="button"
            onClick={async () => {
              setSaindo(true);
              await sair();
            }}
            disabled={saindo}
            title="Sair"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-lateral-suave transition-colors hover:bg-white/10 hover:text-lateral-tinta disabled:opacity-50"
          >
            <IconeSair className="h-[1.125rem] w-[1.125rem]" />
            <span className="sr-only">{saindo ? 'Saindo…' : 'Sair'}</span>
          </button>
        </div>
      </div>
    </>
  );
}

/** Avisado pela tela de plano quando o plano muda, para o consumo não ficar velho. */
export const EVENTO_PLANO_ALTERADO = 'regemcast:plano-alterado';

/** Avisado quando a resposta sobre conversas muda, para o menu aparecer (ou sumir) na hora. */
export const EVENTO_CONVERSAS_ALTERADAS = 'regemcast:conversas-alteradas';

/**
 * O resumo da conta que a lateral usa: o consumo do ciclo e se as conversas
 * estão ligadas. Uma leitura só para os dois.
 *
 * A casca monta uma vez só; sem a releitura, o plano e o menu ficavam os da
 * entrada até recarregar a página. Relê ao trocar de tela e quando o plano ou
 * a resposta sobre conversas mudam.
 */
function useResumoDaConta(): ResumoConta | null {
  const { dados, recarregar } = useCarga(() => conta.resumo());
  const caminho = usePathname();

  const primeiraTela = useRef(true);
  useEffect(() => {
    if (primeiraTela.current) {
      primeiraTela.current = false;
      return;
    }
    void recarregar();
  }, [caminho, recarregar]);
  useEffect(() => {
    const ouvir = () => void recarregar();
    window.addEventListener(EVENTO_PLANO_ALTERADO, ouvir);
    window.addEventListener(EVENTO_CONVERSAS_ALTERADAS, ouvir);
    return () => {
      window.removeEventListener(EVENTO_PLANO_ALTERADO, ouvir);
      window.removeEventListener(EVENTO_CONVERSAS_ALTERADAS, ouvir);
    };
  }, [recarregar]);

  return dados;
}

/**
 * Consumo do ciclo, sempre à vista.
 *
 * Só aparece com dado lido. Carregando, mostra o trilho vazio; falhou, some —
 * o painel tem o erro completo, e a lateral não é lugar de mensagem de erro.
 */
function ConsumoLateral({ dados }: { dados: ResumoConta | null }) {
  if (!dados?.uso) return null;

  const { disparos, teto } = dados.uso;
  const pct = teto ? percentual(disparos, teto) : 0;

  return (
    <div className="relative mx-4 mb-3 rounded-xl border border-lateral-borda bg-lateral-2/70 p-3">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-xs font-medium text-lateral-suave">
          {dados.gratisPeloRegem ? 'Grátis pelo Regem' : (dados.plano?.nome ?? 'Uso do ciclo')}
        </p>
        {teto ? <p className="numerico text-xs text-lateral-tinta">{pct}%</p> : null}
      </div>
      <p className="mt-1 text-sm text-lateral-tinta">
        <span className="numerico font-semibold">{formatarNumero(disparos)}</span>
        <span className="text-lateral-suave">
          {teto ? ` de ${formatarNumero(teto)} disparos` : ' disparos no ciclo'}
        </span>
      </p>
      {teto ? (
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10" aria-hidden="true">
          <div
            className={cn(
              'anima-preencher h-full rounded-full',
              pct >= 100 ? 'bg-erro' : pct >= 80 ? 'bg-realce' : 'bg-acento',
            )}
            style={{ width: `${Math.max(pct, 2)}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}
