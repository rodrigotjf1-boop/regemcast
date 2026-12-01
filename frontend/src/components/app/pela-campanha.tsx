'use client';

import { useEffect, useState } from 'react';

import { Alerta } from '@/components/ui/alerta';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { mensagemDoErro } from '@/lib/api';
import { formatarNumero, formatarReais } from '@/lib/formato';
import { campanhas } from '@/lib/servicos';
import type { ConversaoDaCampanha, OrigemDoLink } from '@/lib/tipos';

/** O valor do select para "digitar outra origem". */
const OUTRA = '__outra__';

/**
 * "Pela campanha" (plano de conversão, F4): os pedidos de quem recebeu, na
 * janela, que usaram o cupom da campanha ou vieram pela origem do link dela —
 * a prova de que a venda veio da mensagem. A conta é do servidor; aqui, os
 * números, o que falta saber e o editor do cupom e da origem.
 */
export function PelaCampanha({
  campanhaId,
  rastreio,
  aoSalvar,
}: {
  campanhaId: string;
  rastreio: ConversaoDaCampanha['rastreio'];
  /** Depois de gravar: a tela relê as vendas. */
  aoSalvar: () => void;
}) {
  const [editando, setEditando] = useState(false);
  const temRastreio = Boolean(rastreio.cupom || rastreio.origem);

  return (
    <section aria-labelledby="titulo-pela-campanha" className="space-y-3 rounded-xl border border-borda p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <h3 id="titulo-pela-campanha" className="text-sm font-semibold text-tinta">
            Pela campanha: com o cupom ou o link
          </h3>
          <p className="text-xs leading-relaxed text-tinta-suave">
            Pedidos de quem recebeu, nesta janela, que usaram o cupom da campanha ou entraram pelo link dela. O cupom e o link provam de
            onde veio a venda: aqui não vale a regra da campanha mais recente.
          </p>
        </div>
        <Button tamanho="sm" variante="secundario" aria-expanded={editando} onClick={() => setEditando((v) => !v)}>
          {editando ? 'Fechar' : temRastreio ? 'Trocar cupom e link' : 'Informar cupom e link'}
        </Button>
      </div>

      {temRastreio ? (
        <div className="space-y-2">
          <dl className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2">
            <div className="min-w-0 rounded-xl bg-acento-suave p-3">
              <dt className="text-xs text-tinta-suave">Pedidos pela campanha</dt>
              <dd className="numerico text-lg font-semibold text-tinta">{formatarNumero(rastreio.pedidos)}</dd>
              <dd className="text-xs leading-snug text-tinta-suave">
                {formatarNumero(rastreio.compradores)} {rastreio.compradores === 1 ? 'pessoa' : 'pessoas'}
                {rastreio.cupom && rastreio.origem ? ` · ${formatarNumero(rastreio.porCupom)} com o cupom, ${formatarNumero(rastreio.porOrigem)} pelo link` : ''}
              </dd>
            </div>
            <div className="min-w-0 rounded-xl bg-superficie-2/60 p-3">
              <dt className="text-xs text-tinta-suave">Faturamento pela campanha</dt>
              <dd className="numerico break-words text-lg font-semibold text-tinta">{formatarReais(rastreio.faturamentoCentavos)}</dd>
              <dd className="text-xs leading-snug text-tinta-suave">Total pago, como em &quot;Faturamento&quot;</dd>
            </div>
          </dl>
          <p className="text-xs leading-relaxed text-tinta-suave [overflow-wrap:anywhere]">
            {rastreio.cupom ? (
              <>
                Cupom <strong className="numerico text-tinta">{rastreio.cupom}</strong>
                {rastreio.cupomDoBotao ? ' (o do botão da mensagem)' : ''}
              </>
            ) : (
              'Sem cupom'
            )}
            {' · '}
            {rastreio.origem ? (
              <>
                Origem do link <strong className="text-tinta">{rastreio.origem}</strong>
              </>
            ) : (
              'sem origem do link'
            )}
            .
          </p>
          {rastreio.tambemEmOutra > 0 ? (
            <p className="text-xs leading-relaxed text-tinta-suave">
              {formatarNumero(rastreio.tambemEmOutra)} {rastreio.tambemEmOutra === 1 ? 'desses pedidos aconteceu' : 'desses pedidos aconteceram'} depois
              de uma campanha mais nova chegar à mesma pessoa: em &quot;Compraram&quot; {rastreio.tambemEmOutra === 1 ? 'ele vai' : 'eles vão'} para a mais
              nova; aqui {rastreio.tambemEmOutra === 1 ? 'conta' : 'contam'} para esta, pelo cupom ou pelo link.
            </p>
          ) : null}
        </div>
      ) : (
        <p className="text-xs leading-relaxed text-tinta">
          Informe o cupom que a mensagem divulga ou a origem do link do cardápio para separar quem comprou por causa desta campanha. A
          origem do link se cria no Cardápio Web, em Ver meus links › Catálogo Web › Identificador de Origem.
        </p>
      )}

      {rastreio.semInformacao > 0 ? (
        <p className="text-xs leading-relaxed text-tinta-suave">
          {formatarNumero(rastreio.semInformacao)} {rastreio.semInformacao === 1 ? 'pedido desta janela foi lido' : 'pedidos desta janela foram lidos'} antes
          de o Regemcast guardar o cupom e a origem: não dá para saber se {rastreio.semInformacao === 1 ? 'usou' : 'usaram'}.
        </p>
      ) : null}

      {editando ? (
        <EditorDoRastreio
          campanhaId={campanhaId}
          rastreio={rastreio}
          aoSalvar={() => {
            setEditando(false);
            aoSalvar();
          }}
        />
      ) : null}
    </section>
  );
}

function EditorDoRastreio({
  campanhaId,
  rastreio,
  aoSalvar,
}: {
  campanhaId: string;
  rastreio: ConversaoDaCampanha['rastreio'];
  aoSalvar: () => void;
}) {
  // O cupom do botão não aparece no campo: vazio continua valendo ele.
  const [cupom, setCupom] = useState(rastreio.cupomDoBotao ? '' : (rastreio.cupom ?? ''));
  const [origens, setOrigens] = useState<OrigemDoLink[] | null>(null);
  const [erroDasOrigens, setErroDasOrigens] = useState('');
  const [escolhida, setEscolhida] = useState(rastreio.origem ?? '');
  const [digitada, setDigitada] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState('');

  useEffect(() => {
    let vivo = true;
    campanhas
      .origensDoLink()
      .then((o) => {
        if (!vivo) return;
        setOrigens(o);
        // A origem da campanha que não está na lista (digitada antes) abre como "outra".
        if (rastreio.origem && !o.some((x) => x.origem === rastreio.origem)) {
          setEscolhida(OUTRA);
          setDigitada(rastreio.origem);
        }
      })
      .catch((e) => {
        if (!vivo) return;
        setOrigens([]);
        setErroDasOrigens(mensagemDoErro(e));
        if (rastreio.origem) {
          setEscolhida(OUTRA);
          setDigitada(rastreio.origem);
        }
      });
    return () => {
      vivo = false;
    };
  }, [rastreio.origem]);

  async function salvar() {
    setErro('');
    setSalvando(true);
    try {
      await campanhas.definirRastreio(campanhaId, {
        cupom: cupom.trim() || null,
        origem: (escolhida === OUTRA ? digitada.trim() : escolhida) || null,
      });
      aoSalvar();
    } catch (e) {
      setErro(mensagemDoErro(e));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <form
      className="space-y-3 border-t border-borda pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        void salvar();
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="min-w-0 space-y-1">
          <Label htmlFor={`rastreio-cupom-${campanhaId}`}>Código do cupom</Label>
          <Input id={`rastreio-cupom-${campanhaId}`} value={cupom} maxLength={40} onChange={(e) => setCupom(e.target.value)} placeholder="SEXTA10" />
          <p className="text-xs leading-relaxed text-tinta-suave">
            {rastreio.cupomDoBotao
              ? `O código que o cliente digita no cardápio. Vazio vale o do botão da mensagem (${rastreio.cupom}).`
              : 'O código que o cliente digita no cardápio. Maiúsculas e espaços não importam.'}
          </p>
        </div>
        <div className="min-w-0 space-y-1">
          <Label htmlFor={`rastreio-origem-${campanhaId}`}>Origem do link</Label>
          <Select id={`rastreio-origem-${campanhaId}`} value={escolhida} onChange={(e) => setEscolhida(e.target.value)} disabled={origens === null}>
            <option value="">{origens === null ? 'Carregando as origens…' : 'Nenhuma'}</option>
            {(origens ?? []).map((o) => (
              <option key={o.origem} value={o.origem}>
                {o.origem} · {formatarNumero(o.pedidos)} {o.pedidos === 1 ? 'pedido' : 'pedidos'}
              </option>
            ))}
            <option value={OUTRA}>Outra (digitar)</option>
          </Select>
          {escolhida === OUTRA ? (
            <Input
              aria-label="Origem do link, como está no Cardápio Web"
              value={digitada}
              maxLength={80}
              onChange={(e) => setDigitada(e.target.value)}
              placeholder="insta"
            />
          ) : null}
          <p className="text-xs leading-relaxed text-tinta-suave">
            {erroDasOrigens
              ? `Não consegui ler as origens dos pedidos (${erroDasOrigens}). Dá para digitar.`
              : 'As origens que já apareceram nos pedidos dos últimos 90 dias. A origem se cria no Cardápio Web: Ver meus links › Catálogo Web › Identificador de Origem.'}
          </p>
        </div>
      </div>
      {erro ? <Alerta>{erro}</Alerta> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" tamanho="sm" carregando={salvando}>
          Salvar cupom e link
        </Button>
      </div>
    </form>
  );
}
