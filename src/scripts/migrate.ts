// ══════════════════════════════════════════════════════════════════════
// Database Migration Runner - Raw PostgreSQL
// Reads src/models/schema.sql and applies incremental migrations
// ══════════════════════════════════════════════════════════════════════

import fs from 'fs';
import path from 'path';
import { query, pool } from '../config/database';
import logger from '../utils/logger';
import { runMigration as runRecurringMigration } from './migrate_recurring_and_payments';
import { runMigration as runSubscriptionsMigration } from './migrate_subscriptions_and_manual_payments';
import { runMigration as runUserPermissionsMigration } from './migrate_user_permissions';
import { runMigration as runSubscriptionManagementMigration } from './migrate_subscription_management';
import { runMigration as runPayPalMigration } from './migrate_paypal_settings';
import { runMigration as runWhitelistMigration } from './migrate_whitelist_and_cancellation';
import { runStandalonePayPerDocGoogleMigration } from './migrate_standalone_payperdoc_google';
import { runMpesaC2bMigration } from './migrate_mpesa_c2b';
import { runPlatformMpesaC2bMigration } from './migrate_platform_mpesa_c2b';
import { runPlatformC2bExtraMigration } from './migrate_platform_c2b_extra';
import { runPaystackCardsMigration } from './migrate_paystack_cards';
import { runTaskGanttMigration } from './migrate_task_gantt';
import { runTaxClassificationMigration } from './migrate_tax_classification_and_pricing_mode';
import { runCalendarWhatsappEmailMigration } from './migrate_calendar_whatsapp_email';
import { runWhatsappWebhooksMigration } from './migrate_whatsapp_webhooks';
import { runReceiptsAndCurrenciesMigration } from './migrate_receipts_and_currencies';
import { runGlobalUsdPricingMigration } from './migrate_global_usd_pricing';
import { runTaxEinvoicingMigration } from './migrate_tax_einvoicing';
import { runEncryptTenantCredentialsMigration } from './migrate_encrypt_tenant_credentials';
import { runPaymentOptionsMigration } from './migrate_payment_options';
import { runPushNotificationsMigration } from './migrate_push_notifications';
import { runAnalyticsMigration } from './migrate_analytics';
import { runBackgroundJobsMigration } from './migrate_background_jobs';
import { runProjectCollaborationMigration } from './migrate_project_collaboration';
import { runSmsAndBroadcastsMigration } from './migrate_sms_and_broadcasts';
import { runPlatformMaintenanceMigration } from './migrate_platform_maintenance';
import { runEmailSuppressionsMigration } from './migrate_email_suppressions';
import { runExpenseCostingMigration } from './migrate_expense_costing';
import { runProjectAssetsMigration } from './migrate_project_assets';
import { runPlatformGatewaySharingMigration } from './migrate_platform_gateway_sharing';

const migrateLogger = logger.child('Migrate');

export async function runMigration(closePool: boolean = true): Promise<void> {
  const schemaPath = path.join(__dirname, '..', 'models', 'schema.sql');
  migrateLogger.info('Starting database migration...', { schemaPath });

  try {
    const sql = fs.readFileSync(schemaPath, 'utf8');
    await query(sql);
    migrateLogger.info('✅ Base database schema applied successfully!');

    // Run incremental migrations to guarantee all columns and enums are up to date
    await runRecurringMigration();
    await runSubscriptionsMigration();
    await runUserPermissionsMigration();
    await runSubscriptionManagementMigration();
    await runPayPalMigration();
    await runWhitelistMigration();
    // Must precede the tax migration, which backfills from quotations/invoices.include_vat
    await runStandalonePayPerDocGoogleMigration();
    await runMpesaC2bMigration();
    await runPlatformMpesaC2bMigration();
    await runPlatformC2bExtraMigration();
    await runPaystackCardsMigration();
    await runTaskGanttMigration();
    await runTaxClassificationMigration();
    await runCalendarWhatsappEmailMigration();
    await runWhatsappWebhooksMigration();
    await runReceiptsAndCurrenciesMigration();
    await runGlobalUsdPricingMigration();
    await runTaxEinvoicingMigration();
    await runEncryptTenantCredentialsMigration();
    await runPaymentOptionsMigration();
    await runPushNotificationsMigration();
    await runAnalyticsMigration();
    await runBackgroundJobsMigration();
    await runProjectCollaborationMigration();
    await runSmsAndBroadcastsMigration();
    // Needs email_broadcasts (above) for the email notice link
    await runPlatformMaintenanceMigration();
    await runEmailSuppressionsMigration();
    await runExpenseCostingMigration();
    // Needs expense_plans (above) for its asset_id column
    await runProjectAssetsMigration();
    await runPlatformGatewaySharingMigration();

    migrateLogger.info('✅ All database migrations completed successfully!');
  } catch (error: any) {
    migrateLogger.error('❌ Migration failed', { error: error.message });
    throw error;
  } finally {
    if (closePool) {
      await pool.end();
    }
  }
}

if (require.main === module) {
  runMigration(true)
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
}

export default runMigration;
