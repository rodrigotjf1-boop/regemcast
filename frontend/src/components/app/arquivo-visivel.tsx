'use client';

import { useEffect, useState, type ReactNode } from 'react';

/**
 * Imagem e vídeo de um modelo ou de uma campanha, com o que mostrar quando o
 * navegador não consegue abrir.
 *
 * Sem isto a falha aparecia como o ícone de imagem quebrada, que não diz nada:
 * a pessoa não sabia se a foto não subiu, se a mensagem ia sair sem ela, ou se
 * era só a prévia.
 */
function useFalha(endereco: string): [boolean, () => void] {
  const [falhou, setFalhou] = useState(false);
  // Arquivo novo, tentativa nova.
  useEffect(() => setFalhou(false), [endereco]);
  return [falhou, () => setFalhou(true)];
}

export function ImagemDoArquivo({
  endereco,
  seFalhar,
  className = 'h-full w-full object-cover',
}: {
  endereco: string;
  /** O que aparece no lugar quando a imagem não abre. */
  seFalhar: ReactNode;
  className?: string;
}) {
  const [falhou, marcar] = useFalha(endereco);
  if (falhou) return <>{seFalhar}</>;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- servida pela nossa API (com o cookie) ou pela Meta
    <img src={endereco} alt="" referrerPolicy="no-referrer" onError={marcar} className={className} />
  );
}

export function VideoDoArquivo({
  endereco,
  seFalhar,
  className = 'h-full w-full object-contain',
}: {
  endereco: string;
  seFalhar: ReactNode;
  className?: string;
}) {
  const [falhou, marcar] = useFalha(endereco);
  if (falhou) return <>{seFalhar}</>;
  return (
    // Só o começo do arquivo até a pessoa apertar o play: no 4G, 16 MB de prévia pesam.
    <video src={endereco} controls playsInline preload="metadata" onError={marcar} className={className} />
  );
}
