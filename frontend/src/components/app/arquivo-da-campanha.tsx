'use client';

import { useRef, useState } from 'react';

import { ImagemDoArquivo, VideoDoArquivo } from '@/components/app/arquivo-visivel';
import { Button } from '@/components/ui/button';
import { mensagemDoErro } from '@/lib/api';
import { midia } from '@/lib/servicos';

export type TipoDoTopo = 'image' | 'video' | 'document';

const TEXTOS: Record<TipoDoTopo, { titulo: string; o: string; aceita: string; limite: string; glifo: string }> = {
  image: { titulo: 'Imagem do topo', o: 'a imagem', aceita: 'image/jpeg,image/png', limite: 'JPG ou PNG · até 5 MB', glifo: '🖼' },
  video: { titulo: 'Vídeo do topo', o: 'o vídeo', aceita: 'video/mp4,video/3gpp', limite: 'MP4 · até 16 MB', glifo: '▶' },
  document: { titulo: 'Documento do topo', o: 'o documento', aceita: 'application/pdf', limite: 'PDF · até 16 MB', glifo: '📄' },
};

/**
 * O arquivo que vai no topo da mensagem desta campanha.
 *
 * O modelo aprovado fixa o TIPO (imagem, vídeo, documento); o arquivo vai de
 * novo a cada envio. Por padrão é o do próprio modelo: o que a pessoa subiu
 * aqui, ou o que está guardado na Meta quando o modelo já existia na conta.
 * Trocar vale só para esta campanha e não mexe no modelo.
 */
export function ArquivoDaCampanha({
  tipo,
  doModelo,
  veioDaMeta,
  escolhido,
  aoMudar,
}: {
  tipo: TipoDoTopo;
  /** O endereço do arquivo do modelo, para mostrar; nulo = não temos. */
  doModelo: string | null;
  /** O modelo já existia na conta da Meta: o arquivo dele é puxado de lá. */
  veioDaMeta: boolean;
  /** `midia:<id>` escolhido nesta campanha; vazio = o do modelo. */
  escolhido: string;
  aoMudar: (referencia: string) => void;
}) {
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState('');
  const [nome, setNome] = useState('');
  const campo = useRef<HTMLInputElement>(null);
  const t = TEXTOS[tipo];
  const endereco = escolhido ? midia.endereco(escolhido) : doModelo;

  async function escolher(arquivo: File) {
    setErro('');
    setEnviando(true);
    try {
      const r = await midia.enviar(arquivo);
      setNome(r.nome);
      aoMudar(r.referencia);
    } catch (e) {
      setErro(mensagemDoErro(e));
    } finally {
      setEnviando(false);
      if (campo.current) campo.current.value = '';
    }
  }

  const situacao = escolhido
    ? `${nome || 'Arquivo escolhido'} · só nesta campanha`
    : doModelo
      ? veioDaMeta
        ? `Vai ${t.o} que está no modelo, na sua conta da Meta.`
        : `Vai ${t.o} do modelo.`
      : `Não temos ${t.o} deste modelo. Escolha o arquivo que vai na mensagem.`;

  const semPrevia = (
    <span className="px-1 text-center text-[0.65rem] leading-tight text-tinta-suave">não consegui mostrar</span>
  );

  return (
    <div className="space-y-2 rounded-lg border border-borda bg-superficie p-2.5" role="group" aria-label={t.titulo}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-md bg-superficie-2 text-lg">
          {endereco && tipo === 'image' ? (
            <ImagemDoArquivo endereco={endereco} seFalhar={semPrevia} />
          ) : (
            <span aria-hidden>{t.glifo}</span>
          )}
        </div>
        <div className="min-w-0 flex-1 basis-40">
          <p className="text-sm font-medium text-tinta">{t.titulo}</p>
          <p className="break-words text-xs leading-relaxed text-tinta-suave">{situacao}</p>
          <p className="text-xs text-tinta-suave">{t.limite}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <input
            ref={campo}
            type="file"
            accept={t.aceita}
            className="sr-only"
            aria-label={`Escolher ${t.o} desta campanha`}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void escolher(f);
            }}
          />
          <Button variante="secundario" tamanho="sm" carregando={enviando} onClick={() => campo.current?.click()}>
            {endereco ? 'Trocar' : 'Escolher arquivo'}
          </Button>
          {escolhido && doModelo && (
            <Button
              variante="discreto"
              tamanho="sm"
              onClick={() => {
                setNome('');
                setErro('');
                aoMudar('');
              }}
            >
              Usar o do modelo
            </Button>
          )}
        </div>
      </div>
      {endereco && tipo === 'video' && (
        <VideoDoArquivo
          endereco={endereco}
          className="max-h-56 w-full rounded-md bg-black"
          seFalhar={<p className="text-xs text-tinta-suave">Não consegui mostrar o vídeo aqui. Ele vai na mensagem do mesmo jeito.</p>}
        />
      )}
      {erro && <p className="text-xs text-erro">{erro}</p>}
    </div>
  );
}
