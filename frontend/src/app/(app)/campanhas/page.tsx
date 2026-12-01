'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

import { FormularioCampanha } from '@/components/app/formulario-campanha';
import {
  IconeCampanha,
  IconeContatos,
  IconeFechar,
  IconeGrafico,
  IconeMais,
  IconeModelo,
  IconeSetaDireita,
} from '@/components/app/icones';
import { BadgeCampanha, BarraStatus } from '@/components/app/status-campanha';
import { CabecalhoPagina } from '@/components/ui/cabecalho-pagina';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { EsqueletoLista } from '@/components/ui/esqueleto';
import { EstadoErro } from '@/components/ui/estado-erro';
import { mensagemDoErro } from '@/lib/api';
import { nomeDoAplicativo } from '@/lib/aplicativo';
import { nomeDaCategoria } from '@/lib/categorias';
import { JANELA_PADRAO, textoDoRoas } from '@/lib/conversao';
import { formatarData, formatarNumero, formatarReais } from '@/lib/formato';
import { campanhas } from '@/lib/servicos';
import type { ConversaoDasCampanhas, ResumoCampanha, ResumoDaConversao } from '@/lib/tipos';

/**
 * Campanhas.
 *
 * A tela separa **montar** de **disparar**, e isso não é preciosismo: a
 * campanha é gravada antes de qualquer mensagem sair, então um erro no meio do
 * envio deixa o registro de pé — dá para ver o que ia ser enviado, o que saiu e
 * o que falhou. Fazer os dois no mesmo clique significa que um erro no fim
 * apaga o registro de mensagens que já foram cobradas.
 *
 * Por enquanto o disparo acontece no próprio request, com teto de
 * destinatários. É limite de arquitetura, não de produto — some quando a fila
 * entrar —, e aparece na tela como número, não como surpresa.
 */

export default function PaginaCampanhas() {
  const [lista, setLista] = useState<ResumoCampanha[] | null>(null);
  /** As vendas de cada campanha na janela padrão. Falhar aqui não esconde a lista: o cartão só fica sem a linha. */
  const [conversao, setConversao] = useState<ConversaoDasCampanhas | null>(null);
  const [erro, setErro] = useState('');
  const [carregando, setCarregando] = useState(true);
  const [montando, setMontando] = useState(false);

  const carregar = useCallback(async () => {
    setCarregando(true);
    setErro('');
    try {
      setLista(await campanhas.listar());
      campanhas
        .conversaoDaLista(JANELA_PADRAO)
        .then(setConversao)
        .catch(() => setConversao(null));
    } catch (e) {
      setErro(mensagemDoErro(e));
      setLista(null);
    } finally {
      setCarregando(false);
    }
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  // Chegou pelo atalho "Nova campanha" do painel — ou por "Usar em campanha" num
  // bloco (traz a lista) ou num público salvo (traz o público): já abre a montagem.
  const [listaInicial, setListaInicial] = useState<string | undefined>(undefined);
  const [publicoSalvoInicial, setPublicoSalvoInicial] = useState<string | undefined>(undefined);
  useEffect(() => {
    const busca = new URLSearchParams(window.location.search);
    if (busca.get('nova') === '1') setMontando(true);
    setListaInicial(busca.get('lista') ?? undefined);
    setPublicoSalvoInicial(busca.get('publicoSalvo') ?? undefined);
  }, []);

  const saindo = lista?.filter((c) => c.status === 'enviando' || c.status === 'agendada').length ?? 0;

  return (
    <div className="space-y-6 lg:space-y-8">
      <CabecalhoPagina
        icone={<IconeCampanha />}
        sobretitulo={
          lista && lista.length > 0
            ? `${lista.length} ${lista.length === 1 ? 'campanha' : 'campanhas'}${saindo ? ` · ${saindo} saindo agora` : ''}`
            : 'Operação'
        }
        titulo="Campanhas"
        descricao="Cada campanha usa um modelo aprovado e mostra, por pessoa, o que de fato aconteceu com a mensagem."
        acao={
          <>
            {/* Os resultados do período (plano de conversão, F6). */}
            <Link
              href="/campanhas/resultados"
              className="inline-flex items-center gap-1.5 rounded-lg border border-borda bg-superficie px-3 py-2 text-sm font-medium text-tinta hover:border-acento"
            >
              <IconeGrafico className="h-4 w-4" />
              Resultados do período
            </Link>
            <Button
              variante={montando ? 'secundario' : 'primario'}
              onClick={() => setMontando((v) => !v)}
              aria-expanded={montando}
            >
              {montando ? <IconeFechar /> : <IconeMais />}
              {montando ? 'Cancelar' : 'Nova campanha'}
            </Button>
          </>
        }
      />

      {montando && (
        <FormularioCampanha
          listaInicial={listaInicial}
          publicoSalvoInicial={publicoSalvoInicial}
          aoConcluir={() => {
            setMontando(false);
            void carregar();
          }}
        />
      )}

      {carregando && <EsqueletoLista linhas={4} />}

      {!carregando && erro && (
        <EstadoErro
          titulo="Não consegui carregar suas campanhas"
          mensagem={erro}
          aoTentarDeNovo={() => void carregar()}
        />
      )}

      {!carregando && !erro && lista?.length === 0 && !montando && (
        <EmptyState
          icone={<IconeCampanha />}
          titulo="Nenhuma campanha ainda"
          descricao="Monte a primeira escolhendo um modelo aprovado e os números que vão receber."
          acao={
            <Button onClick={() => setMontando(true)}>
              <IconeMais />
              Nova campanha
            </Button>
          }
        />
      )}

      {!carregando && !erro && lista && lista.length > 0 && (
        <ul className="escalonado grid grid-cols-1 gap-4 lg:grid-cols-2">
          {lista.map((c) => (
            <li key={c.id}>
              <CartaoCampanha
                campanha={c}
                vendas={
                  conversao && (conversao.vendas.cardapioWeb || conversao.vendas.fontes.length > 0)
                    ? (conversao.campanhas[c.id] ?? null)
                    : null
                }
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CartaoCampanha({ campanha, vendas }: { campanha: ResumoCampanha; vendas: ResumoDaConversao | null }) {
  const lidas = campanha.porStatus.lida ?? 0;
  const entregues = (campanha.porStatus.entregue ?? 0) + lidas;
  const falhas = campanha.porStatus.falhou ?? 0;
  const base = Math.max(campanha.total, 1);

  return (
    <Link
      href={`/campanhas/${campanha.id}`}
      className="cartao-interativo group flex h-full flex-col gap-4 rounded-card border border-borda bg-superficie p-5 shadow-card"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-superficie-2 text-tinta-suave transition-colors group-hover:bg-acento group-hover:text-acento-contraste">
            <IconeCampanha className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-base font-semibold text-tinta">{campanha.nome}</p>
            {/* Duas linhas: o modelo com o tipo, e o público com a data — numa só, o nome do modelo sumia. */}
            <p className="flex items-center gap-1.5 text-xs text-tinta-suave">
              <IconeModelo className="h-3.5 w-3.5 shrink-0" />
              <span className="numerico truncate">{campanha.modeloNome}</span>
              {nomeDaCategoria(campanha.modeloCategoria) ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="shrink-0 font-medium text-tinta">{nomeDaCategoria(campanha.modeloCategoria)}</span>
                </>
              ) : null}
            </p>
            <p className="flex items-center gap-1.5 text-xs text-tinta-suave">
              <IconeContatos className="h-3.5 w-3.5 shrink-0" />
              {campanha.listaNome || campanha.publicoRotulo ? (
                <>
                  <span className="truncate">{campanha.listaNome ?? campanha.publicoRotulo}</span>
                  <span aria-hidden="true">·</span>
                </>
              ) : null}
              <span className="shrink-0">{formatarData(campanha.criadoEm)}</span>
            </p>
            {/* Quem montou não foi uma pessoa da conta: a campanha chegou por um aplicativo conectado. */}
            {nomeDoAplicativo(campanha.integracaoProduto) ? (
              <p className="truncate text-xs font-medium text-tinta" data-montada-por={campanha.integracaoProduto}>
                Montada pelo {nomeDoAplicativo(campanha.integracaoProduto)}
              </p>
            ) : null}
          </div>
        </div>
        <BadgeCampanha status={campanha.status} />
      </div>

      <dl className="grid grid-cols-3 gap-2 rounded-xl bg-superficie-2/60 p-3 text-center">
        <div>
          <dt className="text-[0.7rem] text-tinta-suave">Destinatários</dt>
          <dd className="numerico text-lg font-semibold text-tinta">{formatarNumero(campanha.total)}</dd>
        </div>
        <div>
          <dt className="text-[0.7rem] text-tinta-suave">Entregues</dt>
          <dd className="numerico text-lg font-semibold text-tinta">
            {Math.round((entregues / base) * 100)}%
          </dd>
        </div>
        <div>
          <dt className="text-[0.7rem] text-tinta-suave">Falhas</dt>
          <dd className={`numerico text-lg font-semibold ${falhas > 0 ? 'text-erro' : 'text-tinta'}`}>
            {formatarNumero(falhas)}
          </dd>
        </div>
      </dl>

      {/* As vendas na janela padrão: só com integração de vendas e com mensagem entregue. */}
      {vendas && vendas.entregues > 0 ? (
        <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-tinta-suave">
          <span>Vendas em {JANELA_PADRAO} dias:</span>
          <span className="numerico font-semibold text-tinta">{formatarReais(vendas.faturamentoCentavos)}</span>
          {vendas.roas !== null ? <span>· retorno {textoDoRoas(vendas.roas)}</span> : null}
        </p>
      ) : null}

      <div className="mt-auto flex items-end justify-between gap-3">
        <BarraStatus porStatus={campanha.porStatus} total={campanha.total} className="min-w-0 flex-1" />
        <IconeSetaDireita className="h-5 w-5 shrink-0 text-tinta-suave transition-transform group-hover:translate-x-1 group-hover:text-tinta" />
      </div>
    </Link>
  );
}
