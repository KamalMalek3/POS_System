import { Pool } from 'pg';
import { hashPassword } from '../common/utils/password.util';
import { loadAppConfig } from '../config/env.schema';

async function seedAdmin(): Promise<void> {
  const config = loadAppConfig();
  const pool = new Pool({ connectionString: config.databaseUrl });
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const roleRes = await client.query<{ id: string }>(
      `SELECT id FROM public.roles WHERE code = 'ADMINISTRATOR'`,
    );
    const adminRole = roleRes.rows[0];
    if (!adminRole) {
      throw new Error('ADMINISTRATOR role not found. Run database migrations and baseline seed first.');
    }

    const existingUser = await client.query<{ id: string }>(
      `SELECT id FROM public.users WHERE email = $1`,
      [config.defaultAdminEmail],
    );

    let adminUserId = existingUser.rows[0]?.id;
    let created = false;

    if (!adminUserId) {
      const passwordHash = await hashPassword(config.defaultAdminPassword);
      const insertUser = await client.query<{ id: string }>(
        `INSERT INTO public.users (email, username, password_hash, full_name, user_type)
         VALUES ($1, 'admin', $2, $3, 'STAFF')
         RETURNING id`,
        [config.defaultAdminEmail, passwordHash, config.defaultAdminName],
      );
      adminUserId = insertUser.rows[0]?.id;
      created = true;
    }

    if (!adminUserId) {
      throw new Error('Failed to resolve administrator user id');
    }

    await client.query(
      `INSERT INTO public.user_roles (user_id, role_id, assigned_by)
       VALUES ($1, $2, $1)
       ON CONFLICT (user_id, role_id) WHERE revoked_at IS NULL DO NOTHING`,
      [adminUserId, adminRole.id],
    );

    await client.query(
      `INSERT INTO public.audit_events (actor_user_id, actor_type, action, entity_type, entity_id, metadata)
       VALUES ($1, 'SYSTEM', $2, 'user', $1, $3::jsonb)`,
      [
        adminUserId,
        created ? 'ADMIN_BOOTSTRAP_CREATED' : 'ADMIN_BOOTSTRAP_VERIFIED',
        JSON.stringify({ email: config.defaultAdminEmail }),
      ],
    );

    await client.query('COMMIT');
    console.log(
      created
        ? `Created default ADMINISTRATOR user '${config.defaultAdminEmail}'.`
        : `Default ADMINISTRATOR user '${config.defaultAdminEmail}' already exists; role verified.`,
    );
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

void seedAdmin().catch((err: unknown) => {
  console.error('Admin seed failed:', err);
  process.exit(1);
});
