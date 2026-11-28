import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsString, Matches, MaxLength, MinLength } from 'class-validator';

import { SenhaForte } from './senha-forte.decorator';

/**
 * O cadastro aberto, sem convite (`CADASTRO_ABERTO`). Os mesmos campos e as
 * mesmas regras do aceite do convite (`AceitarConviteDto`); a diferença é que o
 * e-mail é digitado aqui — e é provado pelo código, antes da conta existir.
 */
export class CodigoCadastroDto {
  @ApiProperty({ example: 'ana@padariaaurora.com.br', maxLength: 180 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail({}, { message: 'Informe um e-mail válido, como maria@empresa.com.br.' })
  @MaxLength(180, { message: 'O e-mail pode ter no máximo 180 caracteres.' })
  email!: string;

  @ApiProperty({ example: 'Ana Prado', maxLength: 120 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'Informe o seu nome.' })
  @MinLength(2, { message: 'O nome precisa ter pelo menos 2 caracteres.' })
  @MaxLength(120, { message: 'O nome pode ter no máximo 120 caracteres.' })
  nome!: string;

  @ApiProperty({ example: 'Padaria Aurora', maxLength: 160 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'Informe o nome da empresa.' })
  @MinLength(2, { message: 'O nome da empresa precisa ter pelo menos 2 caracteres.' })
  @MaxLength(160, { message: 'O nome da empresa pode ter no máximo 160 caracteres.' })
  nomeEmpresa!: string;

  @ApiProperty({ example: '12.345.678/0001-95', description: 'Conferido na Receita: precisa estar ATIVO.' })
  @IsString({ message: 'Informe o CNPJ da empresa.' })
  @MinLength(14, { message: 'Informe o CNPJ completo, com 14 caracteres.' })
  @MaxLength(20, { message: 'Confira o CNPJ.' })
  cnpj!: string;
}

export class CadastrarDto extends CodigoCadastroDto {
  @ApiProperty({ example: 'senha nova 2026', minLength: 10 })
  @SenhaForte('A senha')
  senha!: string;

  @ApiProperty({ example: '123456', description: 'Código enviado ao e-mail informado.' })
  @IsString({ message: 'Informe o código que chegou no seu e-mail.' })
  @Matches(/^[\d\s-]{6,8}$/, { message: 'O código tem 6 dígitos.' })
  codigo!: string;
}
