// ══════════════════════════════════════════════════════════════════════
// Database Types & Domain Enums
// Replaces ORM-generated types with native TypeScript definitions
// ══════════════════════════════════════════════════════════════════════

// ──────────────────────────────────────────────
// ENUMS
// ──────────────────────────────────────────────

export enum UserRole {
  SUPER_ADMIN = 'SUPER_ADMIN',
  TENANT_OWNER = 'TENANT_OWNER',
  PROJECT_MANAGER = 'PROJECT_MANAGER',
  ACCOUNTANT = 'ACCOUNTANT',
  TEAM_MEMBER = 'TEAM_MEMBER',
  CLIENT_PORTAL = 'CLIENT_PORTAL',
}

export enum ProjectStatus {
  PLANNING = 'PLANNING',
  IN_PROGRESS = 'IN_PROGRESS',
  ON_HOLD = 'ON_HOLD',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED',
}

export enum TaskPriority {
  LOW = 'LOW',
  MEDIUM = 'MEDIUM',
  HIGH = 'HIGH',
  URGENT = 'URGENT',
}

export enum TaskStatus {
  TODO = 'TODO',
  IN_PROGRESS = 'IN_PROGRESS',
  IN_REVIEW = 'IN_REVIEW',
  COMPLETED = 'COMPLETED',
  BLOCKED = 'BLOCKED',
}

export enum QuotationStatus {
  DRAFT = 'DRAFT',
  SENT = 'SENT',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  EXPIRED = 'EXPIRED',
  CONVERTED = 'CONVERTED',
}

export enum InvoiceStatus {
  DRAFT = 'DRAFT',
  SENT = 'SENT',
  UNPAID = 'UNPAID',
  PARTIALLY_PAID = 'PARTIALLY_PAID',
  PAID = 'PAID',
  OVERDUE = 'OVERDUE',
  CANCELLED = 'CANCELLED',
  VOID = 'VOID',
}

export enum PaymentMethod {
  MPESA_STK = 'MPESA_STK',
  MPESA_C2B = 'MPESA_C2B',
  MPESA_B2C = 'MPESA_B2C',
  BANK_TRANSFER = 'BANK_TRANSFER',
  CASH = 'CASH',
  CHEQUE = 'CHEQUE',
  CARD = 'CARD',
  PAYPAL = 'PAYPAL',
  MANUAL = 'MANUAL',
  OTHER = 'OTHER',
}

export enum PaymentStatus {
  PENDING = 'PENDING',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
  REVERSED = 'REVERSED',
}

export enum TaxType {
  VAT_16 = 'VAT_16',
  ZERO_RATED = 'ZERO_RATED',
  EXEMPT = 'EXEMPT',
  NON_VAT = 'NON_VAT',
  WITHHOLDING_3 = 'WITHHOLDING_3',
  WITHHOLDING_5 = 'WITHHOLDING_5',
  CUSTOM = 'CUSTOM',
}

export enum TaxPricingMode {
  EXCLUSIVE = 'EXCLUSIVE',
  INCLUSIVE = 'INCLUSIVE',
}

export enum ExpenseCategory {
  MATERIALS = 'MATERIALS',
  LABOUR = 'LABOUR',
  TRANSPORT = 'TRANSPORT',
  EQUIPMENT = 'EQUIPMENT',
  SUBCONTRACTOR = 'SUBCONTRACTOR',
  UTILITIES = 'UTILITIES',
  OFFICE = 'OFFICE',
  MARKETING = 'MARKETING',
  INSURANCE = 'INSURANCE',
  LICENSE_PERMITS = 'LICENSE_PERMITS',
  MISCELLANEOUS = 'MISCELLANEOUS',
}

export enum ExpenseType {
  PURCHASE = 'PURCHASE',
  SERVICE = 'SERVICE',
  RENTAL_HIRE = 'RENTAL_HIRE',
  ASSET_USAGE = 'ASSET_USAGE',
  OTHER = 'OTHER',
}

export enum BillingBasis {
  ONE_OFF = 'ONE_OFF',
  PER_HOUR = 'PER_HOUR',
  PER_DAY = 'PER_DAY',
  PER_WEEK = 'PER_WEEK',
  PER_MONTH = 'PER_MONTH',
  PER_YEAR = 'PER_YEAR',
}

export enum MaintenanceFrequency {
  WEEKLY = 'WEEKLY',
  BIWEEKLY = 'BIWEEKLY',
  MONTHLY = 'MONTHLY',
  QUARTERLY = 'QUARTERLY',
  BIANNUAL = 'BIANNUAL',
  ANNUAL = 'ANNUAL',
  CUSTOM = 'CUSTOM',
}

export enum MaintenanceStatus {
  ACTIVE = 'ACTIVE',
  PAUSED = 'PAUSED',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED',
}

export enum SubscriptionTier {
  STARTER = 'STARTER',
  PROFESSIONAL = 'PROFESSIONAL',
  ENTERPRISE = 'ENTERPRISE',
}

export enum SubscriptionStatus {
  ACTIVE = 'ACTIVE',
  PAST_DUE = 'PAST_DUE',
  CANCELLED = 'CANCELLED',
  CANCELED = 'CANCELED',
  TRIAL = 'TRIAL',
  SUSPENDED = 'SUSPENDED',
  EXPIRED = 'EXPIRED',
}

export enum DarajaShortcodeType {
  PAYBILL = 'PAYBILL',
  TILL = 'TILL',
}

export enum PayoutType {
  SALARY = 'SALARY',
  WAGE = 'WAGE',
  EXPENSE_CLAIM = 'EXPENSE_CLAIM',
  BONUS = 'BONUS',
  COMMISSION = 'COMMISSION',
}

export enum PayoutStatus {
  PENDING = 'PENDING',
  PROCESSING = 'PROCESSING',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
}

export enum AuditAction {
  CREATE = 'CREATE',
  UPDATE = 'UPDATE',
  DELETE = 'DELETE',
  LOGIN = 'LOGIN',
  LOGOUT = 'LOGOUT',
  PAYMENT = 'PAYMENT',
  EXPORT = 'EXPORT',
  IMPORT = 'IMPORT',
  SETTINGS_CHANGE = 'SETTINGS_CHANGE',
}

// ──────────────────────────────────────────────
// ENTITY INTERFACES
// ──────────────────────────────────────────────

export interface SubscriptionPlan {
  id: string;
  name: string;
  tier: SubscriptionTier;
  monthlyPrice: number;
  annualPrice: number;
  price?: number;
  priceUsd?: number | null;
  frequency?: string;
  intervalMonths?: number;
  description?: string;
  maxUsers: number;
  maxProjects: number;
  maxStorageMb: number;
  freePlatformEmailsPerMonth: number;
  freePlatformWhatsappPerMonth: number;
  features?: Record<string, any> | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export type ReceiptChannel = 'EMAIL' | 'WHATSAPP' | 'BOTH';

export interface TenantReceiptFields {
  showTenantLogo?: boolean;
  showTenantAddress?: boolean;
  showTenantEmail?: boolean;
  showTenantPhone?: boolean;
  showTenantKraPin?: boolean;
  showClientEmail?: boolean;
  showClientPhone?: boolean;
  showClientAddress?: boolean;
  showClientKraPin?: boolean;
  showPaymentMethod?: boolean;
  showMpesaRef?: boolean;
  showBankDetails?: boolean;
  showProject?: boolean;
  showItemsBreakdown?: boolean;
  showPaymentHistory?: boolean;
  showBalanceSummary?: boolean;
  showNotes?: boolean;
  showWatermark?: boolean;
  matchInvoiceTheme?: boolean;
  receiptTemplate?: string;
  receiptPrefix?: string;
  receiptFooterNote?: string;
}

export interface TenantDisplayFields {
  showTenantPhone?: boolean;
  showTenantEmail?: boolean;
  showTenantAddress?: boolean;
  showTenantKraPin?: boolean;
  showClientPhone?: boolean;
  showClientEmail?: boolean;
  showClientAddress?: boolean;
  showClientKraPin?: boolean;
  showBankDetails?: boolean;
  showPaymentTerms?: boolean;
  showMpesaDetails?: boolean;
  showTaxBreakdown?: boolean;
  showDiscount?: boolean;
  showProject?: boolean;
  showNotes?: boolean;
  showTerms?: boolean;
  showEtimsQr?: boolean;
}

export type TaxEinvoicingStatus = 'NOT_CONFIGURED' | 'PENDING' | 'ACTIVE' | 'FAILED';

export interface Tenant {
  id: string;
  name: string;
  slug: string;
  email: string;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  country: string;
  kraPin?: string | null;
  vatRegistered: boolean;
  defaultTaxType: TaxType;
  logoUrl?: string | null;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  invoicePrefix: string;
  quotePrefix: string;
  defaultCurrency?: string | null;
  invoiceTemplate?: string;
  displayFields?: TenantDisplayFields;
  invoiceNotes?: string | null;
  paymentTerms?: string | null;
  bankDetails?: string | null;
  paymentOptions?: import('../utils/paymentOptions').PaymentOption[] | null;
  darajaConsumerKey?: string | null;
  darajaConsumerSecret?: string | null;
  darajaPasskey?: string | null;
  darajaShortcode?: string | null;
  darajaShortcodeType: DarajaShortcodeType;
  darajaEnvironment: string;
  darajaC2bEnabled?: boolean;
  darajaC2bShortcode?: string | null;
  darajaC2bConsumerKey?: string | null;
  darajaC2bConsumerSecret?: string | null;
  darajaC2bResponseType?: 'Completed' | 'Cancelled';
  darajaC2bWebhookToken?: string | null;
  darajaC2bRegisteredAt?: Date | null;
  /** Tax-authority e-invoicing connection. Only ACTIVE tenants get a verification hash/QR on invoices. */
  taxEinvoicingStatus?: TaxEinvoicingStatus;
  taxEinvoicingActivatedAt?: Date | null;
  etimsEnvironment?: 'sandbox' | 'production';
  etimsBranchId?: string;
  etimsDeviceSerial?: string | null;
  etimsSdcId?: string | null;
  etimsItemClassCode?: string | null;
  etimsLastError?: string | null;
  cardGatewayProvider?: string | null;
  cardPublicKey?: string | null;
  cardSecretKey?: string | null;
  cardEnabled?: boolean;
  receiptFields?: TenantReceiptFields | null;
  autoSendPaymentReceipt?: boolean;
  autoSendFinalReceipt?: boolean;
  autoReceiptChannel?: ReceiptChannel;
  subscriptionExempt?: boolean;
  billingMode?: 'SUBSCRIPTION' | 'PAY_PER_DOC';
  emailProviderMode?: 'PLATFORM' | 'TENANT_CUSTOM';
  customSmtpHost?: string | null;
  customSmtpPort?: number | null;
  customSmtpSecure?: boolean;
  customSmtpUser?: string | null;
  customSmtpPassEnc?: string | null;
  customSmtpFromName?: string | null;
  customSmtpFromEmail?: string | null;
  customSmtpReplyTo?: string | null;
  whatsappEnabled?: boolean;
  whatsappProviderMode?: 'PLATFORM' | 'TENANT_CUSTOM';
  whatsappPhoneNumberId?: string | null;
  whatsappBusinessAccountId?: string | null;
  whatsappAccessTokenEnc?: string | null;
  whatsappApiVersion?: string | null;
  whatsappTemplateName?: string | null;
  whatsappTemplateLang?: string | null;
  whatsappAutoInvoiceReminders?: boolean;
  whatsappPaymentReceipts?: boolean;
  whatsappReminderNote?: string | null;
  whatsappWebhookToken?: string | null;
  whatsappVerifyTokenEnc?: string | null;
  whatsappAppSecretEnc?: string | null;
  whatsappWebhookVerifiedAt?: Date | null;
  whatsappWebhookLastEventAt?: Date | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface TenantSubscription {
  id: string;
  tenantId: string;
  planId: string;
  status: SubscriptionStatus;
  billingCycle: string;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  autoRenew: boolean;
  mpesaReceiptNo?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type PermissionLevel = 'none' | 'view' | 'manage';
export type ProjectScope = 'ALL' | 'ASSIGNED';

export interface UserModulePermissions {
  projects: PermissionLevel;
  calendar: PermissionLevel;
  maintenance: PermissionLevel;
  quotations: PermissionLevel;
  invoices: PermissionLevel;
  expenses: PermissionLevel;
  accounting: PermissionLevel;
  team: PermissionLevel;
  clients: PermissionLevel;
  settings: PermissionLevel;
  audit_logs: PermissionLevel;
}

export interface User {
  id: string;
  tenantId?: string | null;
  email: string;
  passwordHash: string;
  firstName: string;
  lastName: string;
  phone?: string | null;
  nationalId?: string | null;
  role: UserRole;
  projectScope?: ProjectScope;
  permissions?: UserModulePermissions | null;
  mpesaNumber?: string | null;
  bankName?: string | null;
  bankAccount?: string | null;
  hourlyRate?: number | null;
  fixedRate?: number | null;
  avatarUrl?: string | null;
  googleId?: string | null;
  authProvider?: 'LOCAL' | 'GOOGLE' | 'BOTH';
  isActive: boolean;
  lastLoginAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface UserWithTenant extends User {
  tenant?: {
    id: string;
    name: string;
    isActive: boolean;
  } | null;
}

export interface Client {
  id: string;
  tenantId: string;
  name: string;
  contactPerson?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  country: string;
  kraPin?: string | null;
  notes?: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface Project {
  id: string;
  tenantId: string;
  clientId?: string | null;
  name: string;
  code: string;
  description?: string | null;
  status: ProjectStatus;
  budget?: number | null;
  startDate?: Date | null;
  endDate?: Date | null;
  completedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProjectMember {
  id: string;
  projectId: string;
  userId: string;
  roleInProject?: string | null;
  rateType: string;
  rate?: number | null;
  joinedAt: Date;
}

export interface Task {
  id: string;
  tenantId: string;
  projectId: string;
  assignedToId?: string | null;
  title: string;
  description?: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  estimatedHours?: number | null;
  actualHours?: number | null;
  startDate?: Date | null;
  dueDate?: Date | null;
  progressPct: number;
  dependsOnTaskId?: string | null;
  completedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Quotation {
  id: string;
  tenantId: string;
  clientId?: string | null;
  projectId?: string | null;
  quotationNumber: string;
  title?: string | null;
  status: QuotationStatus;
  issueDate: Date;
  validUntil: Date;
  subtotal: number;
  taxAmount: number;
  discountAmount: number;
  totalAmount: number;
  currency?: string;
  notes?: string | null;
  terms?: string | null;
  template?: string;
  customColor?: string | null;
  convertedInvoiceId?: string | null;
  recipientName?: string | null;
  recipientEmail?: string | null;
  recipientPhone?: string | null;
  recipientAddress?: string | null;
  recipientCity?: string | null;
  recipientKraPin?: string | null;
  includeVat?: boolean;
  taxType?: TaxType;
  pricingMode?: TaxPricingMode;
  requiresDocPayment?: boolean;
  docPaymentStatus?: 'NOT_REQUIRED' | 'PENDING' | 'PAID';
  docPaymentAmount?: number | null;
  docPaymentRef?: string | null;
  docPaidAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface QuotationItem {
  id: string;
  quotationId: string;
  description: string;
  quantity: number;
  unitPrice: number;
  discountPercent: number;
  taxType: TaxType;
  taxRate: number;
  lineTotal: number;
  lineTax: number;
  sortOrder: number;
}

export interface Invoice {
  id: string;
  tenantId: string;
  clientId?: string | null;
  projectId?: string | null;
  quotationId?: string | null;
  invoiceNumber: string;
  title?: string | null;
  status: InvoiceStatus;
  issueDate: Date;
  dueDate: Date;
  subtotal: number;
  taxAmount: number;
  discountAmount: number;
  totalAmount: number;
  amountPaid: number;
  balanceDue: number;
  currency?: string;
  fullReceiptNumber?: string | null;
  notes?: string | null;
  terms?: string | null;
  template: string;
  customColor?: string | null;
  etimsVerificationHash?: string | null;
  etimsQrPayload?: string | null;
  tenantKraPin?: string | null;
  clientKraPin?: string | null;
  includeVat?: boolean;
  taxType?: TaxType;
  pricingMode?: TaxPricingMode;
  recipientName?: string | null;
  recipientEmail?: string | null;
  recipientPhone?: string | null;
  recipientAddress?: string | null;
  recipientCity?: string | null;
  recipientKraPin?: string | null;
  requiresDocPayment?: boolean;
  docPaymentStatus?: 'NOT_REQUIRED' | 'PENDING' | 'PAID';
  docPaymentAmount?: number | null;
  docPaymentRef?: string | null;
  docPaidAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface InvoiceItem {
  id: string;
  invoiceId: string;
  description: string;
  quantity: number;
  unitPrice: number;
  discountPercent: number;
  taxType: TaxType;
  taxRate: number;
  lineTotal: number;
  lineTax: number;
  sortOrder: number;
}

export interface Payment {
  id: string;
  tenantId: string;
  invoiceId: string;
  amount: number;
  paymentMethod: PaymentMethod;
  status: PaymentStatus;
  paymentDate: Date;
  receiptNumber?: string | null;
  mpesaReceiptNumber?: string | null;
  mpesaPhoneNumber?: string | null;
  mpesaTransactionDate?: string | null;
  mpesaCheckoutRequestId?: string | null;
  mpesaMerchantRequestId?: string | null;
  referenceNumber?: string | null;
  proofUrl?: string | null;
  proofFilename?: string | null;
  recordedByUserId?: string | null;
  notes?: string | null;
  rawCallbackData?: any;
  createdAt: Date;
  updatedAt: Date;
}

export interface Expense {
  id: string;
  tenantId: string;
  projectId?: string | null;
  category: ExpenseCategory;
  description: string;
  amount: number;
  vatAmount: number;
  taxDeductible: boolean;
  billable: boolean;
  receiptUrl?: string | null;
  expenseDate: Date;
  vendor?: string | null;
  referenceNo?: string | null;
  notes?: string | null;
  expenseType: ExpenseType;
  billingBasis: BillingBasis;
  unitRate?: number | null;
  quantity?: number | null;
  periodStart?: string | null;
  periodEnd?: string | null;
  paymentStatus: 'PAID' | 'UNPAID';
  paidDate?: string | null;
  includeInQuotation: boolean;
  markupPercent: number;
  planId?: string | null;
  assetId?: string | null;
  createdById?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type ExpensePlanStatus = 'ACTIVE' | 'ENDED' | 'CANCELLED';

export interface ExpensePlan {
  id: string;
  tenantId: string;
  projectId?: string | null;
  category: ExpenseCategory;
  expenseType: ExpenseType;
  billingBasis: BillingBasis;
  description: string;
  unitRate: number;
  units: number;
  vatRate: number;
  startDate: string;
  endDate?: string | null;
  accruedThrough?: string | null;
  vendor?: string | null;
  billable: boolean;
  includeInQuotation: boolean;
  markupPercent: number;
  status: ExpensePlanStatus;
  assetId?: string | null;
  notes?: string | null;
  createdById?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface TeamPayout {
  id: string;
  tenantId: string;
  userId: string;
  amount: number;
  payoutType: PayoutType;
  paymentMethod: PaymentMethod;
  status: PayoutStatus;
  payoutDate: Date;
  mpesaConversationId?: string | null;
  mpesaOriginatorConversationId?: string | null;
  mpesaTransactionId?: string | null;
  mpesaRecipientNumber?: string | null;
  referenceNumber?: string | null;
  description?: string | null;
  rawResponseData?: any;
  createdAt: Date;
  updatedAt: Date;
}

export interface MaintenanceSchedule {
  id: string;
  tenantId: string;
  projectId?: string | null;
  clientId: string;
  title: string;
  description?: string | null;
  frequency: MaintenanceFrequency;
  status: MaintenanceStatus;
  chargeAmount: number;
  taxType: TaxType;
  pricingMode?: TaxPricingMode;
  startDate: Date;
  nextDueDate: Date;
  lastCompletedDate?: Date | null;
  autoInvoice: boolean;
  notifyDaysBefore: number;
  notes?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuditLog {
  id: string;
  tenantId?: string | null;
  userId?: string | null;
  action: AuditAction;
  entityType: string;
  entityId?: string | null;
  description: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  metadata?: any;
  createdAt: Date;
}

export interface ProjectDocument {
  id: string;
  tenantId: string;
  projectId: string;
  name: string;
  fileUrl: string;
  fileSize: number;
  fileType?: string | null;
  uploadedById?: string | null;
  uploadedByName?: string | null;
  createdAt: Date;
}

export interface SubscriptionInvoice {
  id: string;
  tenantId: string;
  planId?: string | null;
  invoiceNumber: string;
  amount: number;
  taxAmount: number;
  totalAmount: number;
  status: string;
  billingPeriodStart: Date;
  billingPeriodEnd: Date;
  dueDate: Date;
  paidAt?: Date | null;
  paymentMethod?: string | null;
  paymentReference?: string | null;
  paymentInstructions?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

