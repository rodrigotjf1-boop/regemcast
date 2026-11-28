/**
 * Aviso por e-mail à DISTRIBUIÇÃO (o dono do Regemcast) quando alguém pede
 * acesso ou cria uma conta. Sem `AVISO_DISTRIBUICAO_EMAIL`, nada sai.
 *
 * Nunca derruba quem chamou: o aviso é um recibo para a distribuição, e a conta
 * criada ou o pedido gravado não podem voltar atrás porque o provedor de e-mail
 * falhou. Sai DEPOIS do commit.
 */
import type { Logger } from '@nestjs/common';

import { env } from '../../config/env';
import type { EmailService } from './email.service';
import { emailAvisoDaDistribuicao } from './modelos-email';

export interface AvisoDaDistribuicao {
  assunto: string;
  /** Pares rótulo → valor; valor vazio some. */
  linhas: Array<[string, string | null | undefined]>;
  /** Onde ver no console da distribuição. */
  link?: string;
}

export async function avisarDistribuicao(
  email: EmailService | undefined,
  log: Pick<Logger, 'warn'>,
  aviso: AvisoDaDistribuicao,
): Promise<boolean> {
  const para = env.listaEspera?.avisoEmail;
  if (!para || !email) return false;
  try {
    await email.enviar(emailAvisoDaDistribuicao(para, aviso.assunto, aviso.linhas, aviso.link));
    return true;
  } catch (erro) {
    log.warn(`Aviso à distribuição não saiu ("${aviso.assunto}"): ${(erro as Error)?.message ?? erro}`);
    return false;
  }
}
