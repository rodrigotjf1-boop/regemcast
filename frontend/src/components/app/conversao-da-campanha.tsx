'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';

import { ComparacaoComControle } from '@/components/app/comparacao-com-controle';
import { PelaCampanha } from '@/components/app/pela-campanha';
import { Alerta } from '@/components/ui/alerta';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Esqueleto } from '@/components/ui/esqueleto';
import { EstadoErro } from '@/components/ui/estado-erro';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { mensagemDoErro } from '@/lib/api';
import {
  janelaDigitada,
  JANELA_MAXIMA,
  JANELA_PADRAO,
  JANELAS_SUGERIDAS,
  porcentagem,
  rotuloDaJanela,
  seloDasVendas,
  textoDasHoras,
  textoDoRoas,
  textoDoRoi,
} from '@/lib/conversao';
import { formatarDataHora, formatarNumero, formatarReais } from '@/lib/formato';
import { campanhas } from '@/lib/servicos';
import type { ConversaoDaCampanha } from '@/lib/tipos';

/**
 * "Vendas depois da campanha" (plano de conversão, F1): os pedidos de quem
 * recebeu, até N dias depois de a mensagem chegar, com o retorno sobre o que a
 * Meta cobrou e a curva dia a dia. A conta é do servidor; a tela escreve.
 */
export function ConversaoDaCampanha({ campanhaId }: { campanhaId: string }) {
  const [janela, setJanela] = useState(JANELA_PADRAO);
  const [personalizando, setPersonalizando] = useState(false);
  const [digitada, setDigitada] = useState('');
  const [erroDaJanela, setErroDaJanela] = useState('');
  const [dados, setDados] = useState<ConversaoDaCampanha | null>(null);
  const [erro, setErro] = useState('');
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    // Só a resposta da janela pedida por último vale (V64): trocar de janela depressa não mistura os números.
    let vivo = true;
    setErro('');
    setDados(null);
    campanhas
      .conversao(campanhaId, janela)
      .then((r) => vivo && setDados(r))
      .catch((e) => vivo && setErro(mensagemDoErro(e)));
    return () => {
      vivo = false;
    };
  }, [campanhaId, janela, tentativa]);

  function aplicarPersonalizada() {
    const n = janelaDigitada(digitada);
    if (n === null) {
      setErroDaJanela(`Escolha de 1 a ${JANELA_MAXIMA} dias.`);
      return;
    }
    setErroDaJanela('');
    setJanela(n);
  }

  const personalizada = !(JANELAS_SUGERIDAS as readonly number[]).includes(janela);

  return (
    <Card className="anima-entrada">
      <div className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 space-y-1">
            <h2 className="text-base font-semibold text-tinta">Vendas depois da campanha</h2>
            <p className="text-xs leading-relaxed text-tinta-suave">
              Pedidos de quem recebeu, feitos até {janela === 1 ? '24 horas' : `${janela} dias`} depois de a mensagem chegar. Só os
              pedidos da loja (sem 99 e iFood); o valor é o total pago, com a taxa de entrega e já com os descontos.
            </p>
          </div>
          {dados ? (
            <Badge tom={dados.vendas.cardapioWeb || dados.vendas.fontes.length ? 'acento' : 'neutro'}>
              {seloDasVendas(dados.vendas.fontes, dados.vendas.cardapioWeb)}
            </Badge>
          ) : null}
        </div>

        <div className="space-y-2">
          <p id="rotulo-janela" className="text-xs font-medium text-tinta">
            Janela
          </p>
          <div className="flex flex-wrap gap-2" role="group" aria-labelledby="rotulo-janela">
            {JANELAS_SUGERIDAS.map((d) => (
              <BotaoDaJanela
                key={d}
                ativo={!personalizando && janela === d}
                onClick={() => {
                  setPersonalizando(false);
                  setErroDaJanela('');
                  setJanela(d);
                }}
              >
                {rotuloDaJanela(d)}
              </BotaoDaJanela>
            ))}
            <BotaoDaJanela
              ativo={personalizando || personalizada}
              onClick={() => {
                setPersonalizando(true);
                setDigitada(personalizada ? String(janela) : '');
              }}
            >
              {personalizada && !personalizando ? `Personalizar · ${janela} dias` : 'Personalizar'}
            </BotaoDaJanela>
          </div>
          {personalizando ? (
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                aplicarPersonalizada();
              }}
            >
              <div className="space-y-1">
                <Label htmlFor="janela-personalizada">Quantos dias depois da entrega?</Label>
                <Input
                  id="janela-personalizada"
                  inputMode="numeric"
                  value={digitada}
                  onChange={(e) => setDigitada(e.target.value)}
                  placeholder={`1 a ${JANELA_MAXIMA}`}
                  className="w-32"
                  invalido={Boolean(erroDaJanela)}
                />
              </div>
              <Button type="submit" variante="secundario" tamanho="sm">
                Aplicar
              </Button>
              {erroDaJanela ? <p className="w-full text-xs text-erro">{erroDaJanela}</p> : null}
            </form>
          ) : null}
        </div>

        {erro ? (
          <EstadoErro titulo="Não consegui calcular as vendas" mensagem={erro} aoTentarDeNovo={() => setTentativa((t) => t + 1)} />
        ) : !dados ? (
          <div role="status" aria-label="Calculando as vendas" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Esqueleto key={i} className="h-16 w-full" />
            ))}
          </div>
        ) : (
          <>
            <Resultado dados={dados} />
            {/* Pela campanha (F4): o cupom e o link — só com fonte de vendas, e editável mesmo sem entrega ainda. */}
            {dados.vendas.cardapioWeb || dados.vendas.fontes.length ? (
              <PelaCampanha campanhaId={campanhaId} rastreio={dados.rastreio} aoSalvar={() => setTentativa((t) => t + 1)} />
            ) : null}
            {/* Grupo de controle (F5): só quando a campanha tem um, e com fonte de vendas. */}
            {dados.controle && (dados.vendas.cardapioWeb || dados.vendas.fontes.length) ? <ComparacaoComControle c={dados.controle} /> : null}
          </>
        )}
      </div>
    </Card>
  );
}

function BotaoDaJanela({ ativo, onClick, children }: { ativo: boolean; onClick: () => void; children: ReactNode }) {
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

function Resultado({ dados }: { dados: ConversaoDaCampanha }) {
  const semIntegracao = !dados.vendas.cardapioWeb && dados.vendas.fontes.length === 0;
  if (semIntegracao) {
    return (
      <Alerta tom="informacao">
        As vendas vêm da integração com o cardápio da loja. Ligue o Cardápio Web em{' '}
        <Link href="/integracoes" className="font-medium underline underline-offset-4">
          Integrações
        </Link>{' '}
        para ver quanto cada campanha vendeu.
      </Alerta>
    );
  }
  if (dados.entregues === 0) {
    return <Alerta tom="informacao">Nenhuma mensagem desta campanha foi entregue ainda: as vendas contam a partir da entrega.</Alerta>;
  }

  const maior = Math.max(1, ...dados.curva.map((d) => d.faturamentoCentavos));

  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2 lg:grid-cols-4">
        <Indicador rotulo="Compraram" valor={formatarNumero(dados.compradores)} apoio={`${porcentagem(dados.conversao)} das ${formatarNumero(dados.entregues)} entregues`} />
        <Indicador rotulo="Faturamento" valor={formatarReais(dados.faturamentoCentavos)} apoio={`${formatarNumero(dados.pedidos)} ${dados.pedidos === 1 ? 'pedido' : 'pedidos'}`} />
        <Indicador
          rotulo="Ticket médio"
          valor={dados.ticketMedioCentavos === null ? '—' : formatarReais(dados.ticketMedioCentavos)}
          apoio={`1º pedido em ${textoDasHoras(dados.horasAtePrimeiroPedido)} (mediana)`}
        />
        <Indicador
          rotulo="Investido na Meta"
          valor={dados.investido.centavos === null ? '—' : formatarReais(dados.investido.centavos)}
          apoio="Estimativa pela tarifa; vale a fatura da Meta"
        />
        <Indicador rotulo="Retorno (ROAS)" valor={textoDoRoas(dados.roas)} apoio="Faturamento ÷ investido" destaque />
        <Indicador rotulo="ROI" valor={textoDoRoi(dados.roi)} apoio="Sobre o faturamento, não sobre o lucro" />
      </dl>

      <div className="space-y-2 text-xs leading-relaxed text-tinta-suave">
        {dados.investido.motivo ? <p>{dados.investido.motivo}</p> : null}
        {dados.contandoAte ? (
          <p>
            A janela ainda está aberta: os números podem crescer até <strong className="text-tinta">{formatarDataHora(dados.contandoAte)}</strong>.
          </p>
        ) : null}
        {dados.sobrepostos > 0 ? (
          <p>
            {formatarNumero(dados.sobrepostos)} {dados.sobrepostos === 1 ? 'pedido desta janela foi contado' : 'pedidos desta janela foram contados'} para uma
            campanha mais nova, que a pessoa recebeu depois desta (vale a mais recente).
          </p>
        ) : null}
        {dados.vendas.atualizadasAte ? <p>Pedidos do Cardápio Web lidos até {formatarDataHora(dados.vendas.atualizadasAte)} (a leitura é a cada 30 minutos).</p> : null}
        <p>Venda depois da mensagem nem sempre é venda por causa dela: quem compra toda semana compraria de qualquer jeito.</p>
      </div>

      <section aria-labelledby="titulo-dia-a-dia" className="space-y-2">
        <h3 id="titulo-dia-a-dia" className="text-sm font-semibold text-tinta">
          Dia a dia depois da entrega
        </h3>
        <ol className="space-y-2">
          {dados.curva.map((d) => (
            <li key={d.dia} className="rounded-lg border border-borda p-2.5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <span className="text-sm font-medium text-tinta">
                  {d.dia}º dia <span className="text-xs font-normal text-tinta-suave">({d.dia === 1 ? 'primeiras 24 h' : `${(d.dia - 1) * 24}–${d.dia * 24} h`})</span>
                </span>
                <span className="numerico text-sm text-tinta">
                  {formatarReais(d.faturamentoCentavos)} · {formatarNumero(d.pedidos)} {d.pedidos === 1 ? 'pedido' : 'pedidos'}
                </span>
              </div>
              <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-superficie-2" aria-hidden="true">
                <div className="h-full rounded-full bg-acento" style={{ width: `${Math.round((d.faturamentoCentavos / maior) * 100)}%` }} />
              </div>
              <p className="mt-1 text-xs text-tinta-suave">
                Acumulado: {formatarReais(d.acumuladoCentavos)} · {formatarNumero(d.compradoresAcumulados)}{' '}
                {d.compradoresAcumulados === 1 ? 'pessoa comprou' : 'pessoas compraram'}
                {d.roasAcumulado !== null ? ` · retorno ${textoDoRoas(d.roasAcumulado)}` : ''}
              </p>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function Indicador({ rotulo, valor, apoio, destaque }: { rotulo: string; valor: string; apoio: string; destaque?: boolean }) {
  return (
    <div className={`min-w-0 rounded-xl p-3 ${destaque ? 'bg-acento-suave' : 'bg-superficie-2/60'}`}>
      <dt className="text-xs text-tinta-suave">{rotulo}</dt>
      <dd className="numerico break-words text-lg font-semibold text-tinta">{valor}</dd>
      <dd className="text-xs leading-snug text-tinta-suave">{apoio}</dd>
    </div>
  );
}
