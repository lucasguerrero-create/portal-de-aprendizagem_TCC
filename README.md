# Portal de Aprendizagem ONE

> Plataforma web de treinamento corporativo para organizar conteúdos, acompanhar a aprendizagem e apoiar a gestão dos treinamentos da ONE.

## Introdução

O Portal ONE reúne em um só lugar a atribuição de treinamentos, o estudo por módulos e aulas, a avaliação de aprendizagem e o registro de conclusão. A plataforma oferece áreas diferentes para colaboradores e administradores, com progresso persistente e informações de acompanhamento para a gestão.

Este repositório contém uma cópia pública do código-fonte do portal: interface web, API, bibliotecas compartilhadas, scripts e recursos necessários para instalação e validação local. Ele não representa uma publicação do ambiente de produção.

## Objetivos

### Objetivo geral

Centralizar a gestão e a realização de treinamentos corporativos, oferecendo uma jornada de aprendizagem acompanhável para colaboradores e ferramentas de administração para organizar conteúdos, atribuições e resultados.

### Objetivos específicos

- Organizar os treinamentos em módulos, aulas, materiais de apoio e quizzes.
- Registrar o progresso de cada colaborador e permitir que ele retome seu percurso em outro acesso.
- Definir critérios de conclusão, como aulas obrigatórias, nota mínima e limite de tentativas.
- Apoiar a administração de colaboradores, departamentos, conteúdos, atribuições e convites.
- Disponibilizar indicadores de conclusão, desempenho, atividade e certificados.

## Perfis de acesso

- **Colaborador:** consulta os treinamentos atribuídos, estuda as aulas, responde aos quizzes, acompanha o próprio progresso, envia feedback e acessa os certificados.
- **Administrador:** gerencia departamentos, colaboradores, treinamentos, atribuições, convites, feedbacks, certificados e indicadores do portal.

## Funcionalidades

### Área do colaborador

- Painel com treinamentos atribuídos e estados de andamento, conclusão e não iniciado.
- Filtros para localizar treinamentos por situação e consulta de prazos de conclusão.
- Percursos organizados em módulos e aulas, com vídeos, textos de apoio, pontos importantes e materiais complementares em PDF.
- Registro de progresso das aulas e dos vídeos, com retomada do conteúdo no próximo acesso.
- Quiz de fixação liberado conforme os critérios definidos para o treinamento, com nota mínima e tentativas controladas.
- Emissão e download de certificado após a conclusão dos critérios do treinamento.
- Página de verificação do registro do certificado por identificador. A verificação confirma um registro interno do portal; não representa acreditação acadêmica ou profissional.
- Envio de avaliação de 1 a 5 estrelas e comentário após a conclusão.
- Consulta ao perfil e ao resumo do percurso de aprendizagem.

### Área administrativa

- Cadastro e organização de departamentos e colaboradores.
- Criação, edição, publicação e busca de treinamentos, com categoria, carga horária, resumo, objetivos e identificação visual.
- Edição de módulos, aulas, vídeos, materiais complementares e perguntas de quiz.
- Configuração de critérios de conclusão: exigência de aulas concluídas, nota mínima e número máximo de tentativas.
- Atribuição de treinamentos a colaboradores ou departamentos, com acompanhamento de prazos e situação dos convites.
- Nova tentativa de envio de convites que não foram enviados com sucesso.
- Verificação da disponibilidade dos vídeos do YouTube cadastrados nos treinamentos.
- Painel de indicadores com filtros por período, departamento e treinamento; inclui atribuições, conclusão, quizzes, notas, tempo ativo e prazos vencidos.
- Exportação dos registros filtrados do painel em CSV.
- Consulta de feedbacks recebidos e certificados emitidos.

## Desenvolvimento e arquitetura

O portal é dividido em uma interface web, uma API e pacotes compartilhados. A interface apresenta os fluxos específicos de cada perfil. A API valida as ações e registra dados de sessão, conteúdo, progresso, avaliações e certificados. O banco MySQL mantém os dados persistentes; os contratos e esquemas compartilhados apoiam a comunicação entre a interface e a API.

A jornada de aprendizagem segue o fluxo: **atribuição → estudo das aulas → quiz → conclusão → certificado e feedback**. Os critérios de conclusão são verificados pelo servidor. As alterações em um treinamento passam a valer para novas atribuições; atribuições existentes preservam a versão do conteúdo que receberam.

### Tecnologias

- **Interface:** React, TypeScript e Vite.
- **API:** Node.js, TypeScript e Express.
- **Dados:** MySQL 8 e Drizzle ORM.
- **Workspace:** pnpm, com pacotes compartilhados para cliente da API, especificação OpenAPI, validação e recursos de vídeo.
- **Arquivos e e-mail:** os fluxos de upload dependem do sidecar do Replit Object Storage nesta versão; o envio de e-mails pode ser configurado com Resend.

### Estrutura do repositório

- `artifacts/one-training-portal`: interface web e recursos visuais.
- `artifacts/api-server`: API Express e suas rotas.
- `lib/api-client-react`: cliente React tipado para a API.
- `lib/api-spec`: especificação OpenAPI e configuração de geração.
- `lib/api-zod`: esquemas compartilhados de validação.
- `lib/db`: acesso a dados e scripts SQL do portal.
- `lib/portal-video`: validação e helpers para vídeos.
- `scripts`: scripts de apoio ao desenvolvimento e à validação.

## Requisitos para execução local

- Node.js 24.
- pnpm 10.
- MySQL 8 com conexão TLS que valide o certificado e a identidade DNS do servidor.

## Instalação e validação

Na raiz do repositório, instale as dependências e execute as validações disponíveis:

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run build
```

O `typecheck` valida as bibliotecas compartilhadas, a interface e a API. O `build` executa a validação de tipos e gera a interface estática e a API compilada.

## Configuração do banco e da API

1. Copie `.env.example` para `.env` e substitua os valores de exemplo por configurações locais. Não reutilize os valores de exemplo nem coloque credenciais reais no Git.
2. Use um MySQL 8 de desenvolvimento com TLS ativo, certificado CA confiável e nome DNS explícito para validação da identidade do servidor.
3. Crie primeiro um banco MySQL novo e vazio chamado `portal_staging` e aplique os arquivos SQL em ordem:

```sh
mysql --host=$PORTAL_STAGING_MYSQL_HOST --port=$PORTAL_STAGING_MYSQL_PORT --user=$PORTAL_STAGING_MYSQL_USER --password --database=$PORTAL_STAGING_MYSQL_DATABASE < lib/db/migrations/mysql/portal-schema.sql
mysql --host=$PORTAL_STAGING_MYSQL_HOST --port=$PORTAL_STAGING_MYSQL_PORT --user=$PORTAL_STAGING_MYSQL_USER --password --database=$PORTAL_STAGING_MYSQL_DATABASE < lib/db/migrations/mysql/portal-locks.sql
```

Os scripts criam a estrutura e os registros técnicos de lock; não incluem dados de colaboradores ou treinamentos. Use-os somente para inicializar um banco novo e vazio.

Carregue as variáveis do arquivo `.env` no terminal antes de iniciar a API:

```sh
set -a
. ./.env
set +a
pnpm --filter @workspace/api-server run dev
```

`SESSION_SECRET` é obrigatório para as sessões de login. O provisionamento opcional do primeiro administrador exige `PORTAL_INITIAL_ADMIN_BOOTSTRAP=true`, `PORTAL_INITIAL_ADMIN_EMAIL` e `PORTAL_INITIAL_ADMIN_PASSWORD`; mantenha-o desativado até configurar esses valores.

O envio de convites e de redefinições de senha requer `RESEND_API_KEY`, `RESEND_FROM_EMAIL` e `PORTAL_PUBLIC_URL`. Não inclua chaves, senhas, certificados privados ou outros segredos em commits.

O armazenamento de arquivos depende do sidecar do Replit Object Storage nesta versão. Para usar uploads em um ambiente Replit compatível, configure `PUBLIC_OBJECT_SEARCH_PATHS` e `PRIVATE_OBJECT_DIR`.

## Executar a interface

Com a API em execução na porta 8080, inicie a interface em outro terminal:

```sh
pnpm --filter @workspace/one-training-portal run dev
```

O Vite encaminha chamadas `/api` para `http://127.0.0.1:8080`. Para usar outra origem local, defina `PORTAL_API_TARGET`.

## Segurança e escopo desta cópia

Este repositório usa um histórico Git independente e não inclui configurações de produção, dados pessoais de colaboradores, backups, arquivos gerados ou outros produtos do workspace. Os nomes `portal_staging` e `portal_app` são exemplos genéricos; não identificam bancos de produção.

A cópia é destinada à consulta, avaliação e execução local após a configuração dos serviços necessários. A execução da API depende de um banco MySQL configurado; envio de e-mail e uploads também dependem dos serviços externos correspondentes. Nenhuma configuração de produção do Replit é alterada por este repositório.
