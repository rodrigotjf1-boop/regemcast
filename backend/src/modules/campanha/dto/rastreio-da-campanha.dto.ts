import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

import { TAMANHO_MAXIMO_DA_ORIGEM, TAMANHO_MAXIMO_DO_CUPOM } from '../../../common/rastreio';

/**
 * `PATCH /campanhas/:id/rastreio` (plano de conversão, F4): o cupom e a origem
 * do link que a campanha divulga. Ausente mantém; vazio ou `null` limpa.
 */
export class RastreioDaCampanhaDto {
  /** O código do cupom que a mensagem divulga (o cliente digita no cardápio). Sem ele, vale o do botão "copiar código". */
  @ApiProperty({ required: false, nullable: true, type: String })
  @IsOptional()
  @IsString({ message: 'Informe o cupom como texto.' })
  @MaxLength(TAMANHO_MAXIMO_DO_CUPOM, { message: `O código do cupom aceita até ${TAMANHO_MAXIMO_DO_CUPOM} caracteres.` })
  cupom?: string | null;

  /** O "Identificador de Origem" do link do Cardápio Web que a campanha divulga. */
  @ApiProperty({ required: false, nullable: true, type: String })
  @IsOptional()
  @IsString({ message: 'Informe a origem do link como texto.' })
  @MaxLength(TAMANHO_MAXIMO_DA_ORIGEM, { message: `A origem do link aceita até ${TAMANHO_MAXIMO_DA_ORIGEM} caracteres.` })
  origem?: string | null;
}
