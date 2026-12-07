import { Connector, GoogleAuth, IpAddressTypes } from "@google-cloud/cloud-sql-connector";
import mysql, { type Connection } from "mysql2/promise";

const STAGING_DATABASE = "one_training_portal_staging";
const CREDENTIALS_SECRET = "PORTAL_STAGING_CLOUD_SQL_CREDENTIALS_JSON";
const INSTANCE_NAME_ENV = "PORTAL_STAGING_MYSQL_INSTANCE_CONNECTION_NAME";

type Environment = Record<string, string | undefined>;

type ServiceAccountCredentials = {
  type: "service_account";
  project_id: string;
  client_email: string;
  private_key: string;
};

export type OpenedStagingConnection = {
  connection: Pick<Connection, "query" | "destroy">;
  closeConnector: () => void;
};

function parseServiceAccountCredentials(
  raw: string,
): ServiceAccountCredentials {
  let credentials: Partial<ServiceAccountCredentials>;
  try {
    credentials = JSON.parse(raw) as ServiceAccountCredentials;
  } catch {
    throw new Error("A credencial do Cloud SQL Connector não é JSON válido.");
  }

  if (
    credentials.type !== "service_account" ||
    typeof credentials.project_id !== "string" ||
    typeof credentials.client_email !== "string" ||
    typeof credentials.private_key !== "string"
  ) {
    throw new Error("A credencial do Cloud SQL Connector precisa ser uma chave de service account.");
  }
  return credentials as ServiceAccountCredentials;
}

export async function openCloudSqlStagingConnection(
  env: Environment,
): Promise<OpenedStagingConnection> {
  const database = env.PORTAL_STAGING_MYSQL_DATABASE?.trim();
  const user = env.PORTAL_STAGING_MYSQL_USER;
  const password = env.PORTAL_STAGING_MYSQL_PASSWORD;
  const instanceConnectionName = env[INSTANCE_NAME_ENV]?.trim();
  const rawCredentials = env[CREDENTIALS_SECRET];

  if (database !== STAGING_DATABASE || !user || !password) {
    throw new Error("A conexão pelo Connector aceita somente as credenciais existentes de staging.");
  }
  if (
    !instanceConnectionName ||
    instanceConnectionName.split(":").length !== 3 ||
    instanceConnectionName.split(":").some(part => !/^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/.test(part))
  ) {
    throw new Error("Nome da instância Cloud SQL ausente ou inválido; use project:region:instance.");
  }
  if (!rawCredentials) {
    throw new Error("Secret de credencial do Cloud SQL Connector ausente.");
  }

  const credentials = parseServiceAccountCredentials(rawCredentials);
  const connector = new Connector({
    auth: new GoogleAuth({
      credentials: credentials as NonNullable<ConstructorParameters<typeof GoogleAuth>[0]>["credentials"],
      scopes: ["https://www.googleapis.com/auth/sqlservice.admin"],
    }),
  });

  try {
    const connectorOptions = await connector.getOptions({
      instanceConnectionName,
      ipType: IpAddressTypes.PUBLIC,
    });
    const connection = await mysql.createConnection({
      ...connectorOptions,
      user,
      password,
      database: STAGING_DATABASE,
      connectTimeout: 10_000,
      multipleStatements: false,
      dateStrings: true,
      jsonStrings: true,
    });
    return {
      connection,
      closeConnector: () => connector.close(),
    };
  } catch (error) {
    connector.close();
    throw error;
  }
}
