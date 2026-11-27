# Portal de Aprendizagem ONE

Código-fonte público do portal de treinamentos: interface web, API, tipos compartilhados e esquema de banco. Esta cópia usa histórico Git novo e não inclui configurações de produção, conteúdo de outros artefatos, dados de colaboradores, backups ou arquivos gerados.

## Requisitos

- Node.js 24
- pnpm 10
- MySQL 8 com conexão TLS que valide o certificado e a identidade DNS do servidor

## Instalação e validação

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run build
```

O `typecheck` valida as bibliotecas compartilhadas, a interface e a API. O `build` também gera a interface estática e a API compilada.

## Configuração da API

Copie `.env.example` para `.env`, substitua os exemplos e carregue o arquivo no terminal antes de iniciar a API:

```sh
set -a
. ./.env
set +a
pnpm --filter @workspace/api-server run dev
```

Para o banco de desenvolvimento, use `PORTAL_STAGING_MYSQL_HOST`, `PORTAL_STAGING_MYSQL_PORT`, `PORTAL_STAGING_MYSQL_DATABASE=portal_staging`, `PORTAL_STAGING_MYSQL_USER`, `PORTAL_STAGING_MYSQL_PASSWORD`, `PORTAL_STAGING_MYSQL_TLS_SERVER_NAME` e o certificado CA em `PORTAL_STAGING_MYSQL_CA`. O servidor exige uma identidade DNS TLS explícita e não desativa a validação do certificado.

Crie primeiro um banco MySQL vazio chamado `portal_staging` e aplique os arquivos em ordem:

```sh
mysql --host="$PORTAL_STAGING_MYSQL_HOST" --port="$PORTAL_STAGING_MYSQL_PORT" \
  --user="$PORTAL_STAGING_MYSQL_USER" --password \
  --database="$PORTAL_STAGING_MYSQL_DATABASE" < lib/db/migrations/mysql/portal-schema.sql
mysql --host="$PORTAL_STAGING_MYSQL_HOST" --port="$PORTAL_STAGING_MYSQL_PORT" \
  --user="$PORTAL_STAGING_MYSQL_USER" --password \
  --database="$PORTAL_STAGING_MYSQL_DATABASE" < lib/db/migrations/mysql/portal-locks.sql
```

Use somente um banco novo e vazio para a inicialização. Os scripts contêm a estrutura e os dois registros técnicos de lock, não dados de usuários ou treinamentos.

`SESSION_SECRET` é necessário para sessões de login. O provisionamento opcional do primeiro administrador também exige `PORTAL_INITIAL_ADMIN_BOOTSTRAP=true`, `PORTAL_INITIAL_ADMIN_EMAIL` e `PORTAL_INITIAL_ADMIN_PASSWORD`; mantenha o provisionamento desativado até configurar esses valores. Não reutilize credenciais deste exemplo.

O envio de convites e redefinições de senha requer `RESEND_API_KEY`, `RESEND_FROM_EMAIL` e `PORTAL_PUBLIC_URL`. O armazenamento de arquivos depende do sidecar do Replit Object Storage nesta versão; os caminhos `PUBLIC_OBJECT_SEARCH_PATHS` e `PRIVATE_OBJECT_DIR` são necessários para esses fluxos em um ambiente Replit compatível.

## Interface

Com a API em execução na porta 8080, inicie a interface em outro terminal:

```sh
pnpm --filter @workspace/one-training-portal run dev
```

O Vite encaminha chamadas `/api` para `http://127.0.0.1:8080`. Para outra origem local, defina `PORTAL_API_TARGET`.

## Estrutura

- `artifacts/one-training-portal`: interface web e recursos visuais.
- `artifacts/api-server`: API Express e suas rotas.
- `lib/api-client-react`: cliente React gerado para a API.
- `lib/api-spec`: especificação OpenAPI e configuração de geração.
- `lib/api-zod`: esquemas compartilhados de validação.
- `lib/db`: acesso a dados e esquema SQL do portal.
- `lib/portal-video`: validação e helpers para vídeos.

Arquivos `.replit-artifact` de produção, a configuração do workspace original, os utilitários internos de migração e o histórico de origem foram deixados fora desta cópia. Os valores `portal_staging` e `portal_app` são nomes genéricos de exemplo, não apontam para bancos existentes.
