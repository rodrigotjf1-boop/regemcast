'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';

import { IconeGrafico, IconeVoltar } from '@/components/app/icones';
import { Alerta } from '@/components/ui/alerta';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CabecalhoPagina } from '@/components/ui/cabecalho-pagina';
import { Card } from '@/components/ui/card';
import { Esqueleto } from '@/components/ui/esqueleto';
import { EstadoErro } from '@/components/ui/estado-erro';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { mensagemDoErro } from '@/lib/api';
import { JANELA_PADRAO, JANELAS_SUGERIDAS, porcentagem, rotuloDaJanela, seloDasVendas, textoDoRoas, textoDoRoi } from '@/lib/conversao';
import { formatarData, formatarNumero, formatarReais } from '@/lib/formato';
import { baixarArquivo, csv, reaisNaCelula } from '@/lib/planilha';
import { campanhas } from '@/lib/servicos';
import type { ResultadosDoPeriodo } from '@/lib/tipos';

type Periodo = { de: string; ate: string } | null;

/** AAAA-MM-DD menos `dias` (conta em UTC para não depender do fuso de quem usa). */
function menosDias(data: string, dias: number): string {
  const d = new Date(`${data}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - dias);
  return d.toISOString().slice(0, 10);
}

/**
 * Os resultados do período (plano de conversão, F6): as campanhas disparadas
 * no período, cada uma com as vendas de "Vendas depois da campanha" na mesma
 * janela, os totais e a planilha. A conta é do servidor (o "hoje" também, no
 * fuso da conta); a tela escolhe o período e escreve.
 */
export default function ResultadosDoPeriodoPagina() {
  const [periodo, setPeriodo] = useState<Periodo>(null);
  const [janela, setJanela] = useState(JANELA_PADRAO);
  const [dados, setDados] = useState<ResultadosDoPeriodo | null>(null);
  const [erro, setErro] = useState('');
  const [tentativa, setTentativa] = useState(0);
  /** O "hoje" da conta, que o servidor devolve na primeira leitura (o padrão termina nele). */
  const [hoje, setHoje] = useState<string | null>(null);
  const [escolhendo, setEscolhendo] = useState(false);
  const [de, setDe] = useState('');
  const [ate, setAte] = useState('');
  const [erroDasDatas, setErroDasDatas] = useState('');

  useEffect(() => {
    // Só a resposta da leitura mais nova vale: trocar de período depressa não mistura os números.
    let vivo = true;
    setErro('');
    setDados(null);
    campanhas
      .resultados(periodo?.de ?? null, periodo?.ate ?? null, janela)
      .then((r) => {
        if (!vivo) return;
        setDados(r);
        if (!periodo) setHoje(r.ate);
      })
      .catch((e) => vivo && setErro(mensagemDoErro(e)));
    return () => {
      vivo = false;
    };
  }, [periodo, janela, tentativa]);

  const atalhos: Array<{ rotulo: string; periodo: Periodo }> = hoje
    ? [
        { rotulo: '7 dias', periodo: { de: menosDias(hoje, 6), ate: hoje } },
        { rotulo: '30 dias', periodo: null },
        { rotulo: '90 dias', periodo: { de: menosDias(hoje, 89), ate: hoje } },
        { rotulo: 'Este mês', periodo: { de: `${hoje.slice(0, 8)}01`, ate: hoje } },
      ]
    : [{ rotulo: '30 dias', periodo: null }];
  const mesmo = (a: Periodo, b: Periodo) => (a === null ? b === null : b !== null && a.de === b.de && a.ate === b.ate);

  function aplicarDatas() {
    if (!de || !ate) {
      setErroDasDatas('Escolha as duas datas.');
      return;
    }
    if (de > ate) {
      setErroDasDatas('A data de início vem depois da data de fim.');
      return;
    }
    setErroDasDatas('');
    setPeriodo({ de, ate });
  }

  function baixar() {
    if (!dados) return;
    const conteudo = csv(
      ['Campanha', 'Disparada em', 'Entregues', 'Compraram', 'Conversão (%)', 'Pedidos', 'Faturamento (R$)', 'Investido na Meta (R$)', 'ROAS', 'ROI (%)'],
      dados.campanhas.map((c) => [
        c.nome,
        c.iniciadaEm ? formatarData(c.iniciadaEm) : null,
        c.entregues,
        c.compradores,
        c.conversao === null ? null : Math.round(c.conversao * 1000) / 10,
        c.pedidos,
        reaisNaCelula(c.faturamentoCentavos),
        reaisNaCelula(c.investido.centavos),
        c.roas === null ? null : Math.round(c.roas * 100) / 100,
        c.roi === null ? null : Math.round(c.roi * 1000) / 10,
      ]),
    );
    baixarArquivo(`resultados-${dados.de}-a-${dados.ate}-janela-${dados.janelaDias}d.csv`, conteudo);
  }

  return (
    <div className="space-y-6 lg:space-y-8">
      <Link href="/campanhas" className="group inline-flex items-center gap-1.5 text-sm text-tinta-suave hover:text-tinta">
        <IconeVoltar className="h-4 w-4 transition-transform group-hover:-translate-x-0.5" />
        Campanhas
      </Link>

      <CabecalhoPagina
        icone={<IconeGrafico />}
        sobretitulo="Campanhas"
        titulo="Resultados do período"
        descricao="As campanhas disparadas no período, com as vendas de quem recebeu — a mesma conta de “Vendas depois da campanha” — e os totais."
        acao={
          <Button variante="secundario" onClick={baixar} disabled={!dados || dados.campanhas.length === 0}>
            Baixar planilha
          </Button>
        }
      />

      <Card>
        <div className="space-y-4">
          <div className="space-y-2">
            <p id="rotulo-periodo" className="text-xs font-medium text-tinta">
              Disparadas em
            </p>
            <div className="flex flex-wrap gap-2" role="group" aria-labelledby="rotulo-periodo">
              {atalhos.map((a) => (
                <Botao
                  key={a.rotulo}
                  ativo={!escolhendo && mesmo(periodo, a.periodo)}
                  onClick={() => {
                    setEscolhendo(false);
                    setPeriodo(a.periodo);
                  }}
                >
                  {a.rotulo}
                </Botao>
              ))}
              <Botao
                ativo={escolhendo || (periodo !== null && !atalhos.some((a) => mesmo(periodo, a.periodo)))}
                onClick={() => {
                  setEscolhendo(true);
                  setDe(periodo?.de ?? dados?.de ?? '');
                  setAte(periodo?.ate ?? dados?.ate ?? '');
                }}
              >
                Escolher datas
              </Botao>
            </div>
            {escolhendo ? (
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  aplicarDatas();
                }}
              >
                <div className="space-y-1">
                  <Label htmlFor="periodo-de">De</Label>
                  <Input id="periodo-de" type="date" value={de} onChange={(e) => setDe(e.target.value)} invalido={Boolean(erroDasDatas)} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="periodo-ate">Até</Label>
                  <Input id="periodo-ate" type="date" value={ate} onChange={(e) => setAte(e.target.value)} invalido={Boolean(erroDasDatas)} />
                </div>
                <Button type="submit" variante="secundario" tamanho="sm">
                  Aplicar
                </Button>
                {erroDasDatas ? <p className="w-full text-xs text-erro">{erroDasDatas}</p> : null}
              </form>
            ) : null}
          </div>

          <div className="space-y-2">
            <p id="rotulo-janela-periodo" className="text-xs font-medium text-tinta">
              Vendas até quantos dias depois da entrega
            </p>
            <div className="flex flex-wrap gap-2" role="group" aria-labelledby="rotulo-janela-periodo">
              {JANELAS_SUGERIDAS.map((d) => (
                <Botao key={d} ativo={janela === d} onClick={() => setJanela(d)}>
                  {rotuloDaJanela(d)}
                </Botao>
              ))}
            </div>
          </div>
        </div>
      </Card>

      {erro ? (
        <EstadoErro titulo="Não consegui montar os resultados" mensagem={erro} aoTentarDeNovo={() => setTentativa((t) => t + 1)} />
      ) : !dados ? (
        <div role="status" aria-label="Calculando os resultados" className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <Esqueleto key={i} className="h-20 w-full" />
          ))}
        </div>
      ) : (
        <Resultados dados={dados} />
      )}
    </div>
  );
}

function Resultados({ dados }: { dados: ResultadosDoPeriodo }) {
  const t = dados.totais;
  const semIntegracao = !dados.vendas.cardapioWeb && dados.vendas.fontes.length === 0;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2 text-xs text-tinta-suave">
        <span>
          De <span className="numerico text-tinta">{formatarData(`${dados.de}T12:00:00Z`)}</span> a{' '}
          <span className="numerico text-tinta">{formatarData(`${dados.ate}T12:00:00Z`)}</span> · vendas em {rotuloDaJanela(dados.janelaDias).toLowerCase()}
        </span>
        <Badge tom={semIntegracao ? 'neutro' : 'acento'}>{seloDasVendas(dados.vendas.fontes, dados.vendas.cardapioWeb)}</Badge>
      </div>

      {semIntegracao ? (
        <Alerta tom="informacao">
          As vendas vêm da integração com o cardápio da loja. Ligue o Cardápio Web em{' '}
          <Link href="/integracoes" className="font-medium underline underline-offset-4">
            Integrações
          </Link>{' '}
          para ver quanto cada campanha vendeu.
        </Alerta>
      ) : null}

      {dados.campanhas.length === 0 ? (
        <Card>
          <p className="text-sm text-tinta-suave">Nenhuma campanha foi disparada nesse período.</p>
        </Card>
      ) : (
        <>
          <dl className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2 lg:grid-cols-3">
            <Total rotulo="Campanhas disparadas" valor={formatarNumero(t.campanhas)} apoio={`${formatarNumero(t.entregues)} mensagens entregues`} />
            <Total rotulo="Compraram" valor={formatarNumero(t.compradores)} apoio={`${porcentagem(t.entregues ? t.compradores / t.entregues : null)} de quem recebeu · ${formatarNumero(t.pedidos)} pedidos`} />
            <Total rotulo="Faturamento" valor={formatarReais(t.faturamentoCentavos)} apoio="Total pago, com a entrega e os descontos" destaque />
            <Total rotulo="Investido na Meta" valor={t.investidoCentavos === null ? '—' : formatarReais(t.investidoCentavos)} apoio="Estimativa pela tarifa; vale a fatura da Meta" />
            <Total rotulo="Retorno (ROAS)" valor={textoDoRoas(t.roas)} apoio="Faturamento ÷ investido" />
            <Total rotulo="ROI" valor={textoDoRoi(t.roi)} apoio="Sobre o faturamento, não sobre o lucro" />
          </dl>

          <div className="space-y-1 text-xs leading-relaxed text-tinta-suave">
            {t.semCusto > 0 ? (
              <p>
                {formatarNumero(t.semCusto)} {t.semCusto === 1 ? 'campanha ficou' : 'campanhas ficaram'} fora do investido e do retorno: o custo na Meta não
                pôde ser calculado (moeda diferente de real ou sem a tarifa).
              </p>
            ) : null}
            <p>
              &quot;Compraram&quot; soma as campanhas: quem comprou depois de duas campanhas diferentes conta em cada uma. Cada pedido vai para uma campanha só
              (a mais recente antes dele), então o faturamento não se repete.
            </p>
            {dados.limitado ? <p>O período tem mais de 500 campanhas: a lista e os totais são das 500 disparadas por último.</p> : null}
          </div>

          <section aria-labelledby="titulo-lista-periodo" className="space-y-2">
            <h2 id="titulo-lista-periodo" className="text-base font-semibold text-tinta">
              Campanha por campanha
            </h2>
            <ul className="space-y-2">
              {dados.campanhas.map((c) => (
                <li key={c.id} className="rounded-xl border border-borda bg-superficie p-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <Link href={`/campanhas/${c.id}`} className="min-w-0 font-medium text-tinta underline-offset-4 hover:underline [overflow-wrap:anywhere]">
                      {c.nome}
                    </Link>
                    <span className="text-xs text-tinta-suave">{c.iniciadaEm ? `Disparada em ${formatarData(c.iniciadaEm)}` : 'Sem data de disparo'}</span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-tinta-suave">
                    <span className="numerico text-tinta">{formatarNumero(c.entregues)}</span> entregues ·{' '}
                    <span className="numerico text-tinta">{formatarNumero(c.compradores)}</span> compraram ({porcentagem(c.conversao)}) ·{' '}
                    <span className="numerico text-tinta">{formatarReais(c.faturamentoCentavos)}</span> · investido{' '}
                    <span className="numerico text-tinta">{c.investido.centavos === null ? '—' : formatarReais(c.investido.centavos)}</span> · retorno{' '}
                    <span className="numerico text-tinta">{textoDoRoas(c.roas)}</span>
                  </p>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}

function Botao({ ativo, onClick, children }: { ativo: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={ativo}
      onClick={onClick}
      className={
        'rounded-full border px-3 py-1.5 text-sm font-medium transition-colors ' +
        (ativo ? 'border-transparent bg-acento text-acento-contraste' : 'border-borda bg-superficie text-tinta-suave hover:border-acento')
      }
    >
      {children}
    </button>
  );
}

function Total({ rotulo, valor, apoio, destaque }: { rotulo: string; valor: string; apoio: string; destaque?: boolean }) {
  return (
    <div className={`min-w-0 rounded-xl p-3 ${destaque ? 'bg-acento-suave' : 'bg-superficie-2/60'}`}>
      <dt className="text-xs text-tinta-suave">{rotulo}</dt>
      <dd className="numerico break-words text-lg font-semibold text-tinta">{valor}</dd>
      <dd className="text-xs leading-snug text-tinta-suave">{apoio}</dd>
    </div>
  );
}
