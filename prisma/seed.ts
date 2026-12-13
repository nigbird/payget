import { PrismaClient, MerchantStatus, TeamRole, TeamMemberStatus, TransactionStatus, UserRole } from '@prisma/client'
import bcrypt from 'bcryptjs'
import crypto from 'crypto'
import { encryptMerchantSecretAtRest } from '../src/lib/merchant-secret'

const prisma = new PrismaClient()

async function main() {
  console.log('Start seeding...')

  // No hard-coded credential: take the initial password from the environment,
  // or generate a random one and print it once for the operator. Seeded staff
  // must change it at first login.
  const defaultPassword =
    process.env.SEED_DEFAULT_PASSWORD ||
    `Seed-${crypto.randomBytes(9).toString('base64url')}!9a`
  if (!process.env.SEED_DEFAULT_PASSWORD) {
    console.log('Generated initial password for seeded accounts (shown once):', defaultPassword)
  }
  const hashedDefaultPassword = await bcrypt.hash(defaultPassword, 10)

  // 1. System Configuration
  const systemConfig = await prisma.systemConfig.upsert({
    where: { id: '1' },
    update: {},
    create: {
      id: '1',
      maxFileSizeMB: 5,
      allowedFileTypes: ['.pdf', '.jpg', '.jpeg', '.png'],
      districts: ['Central Business District', 'North Industrial', 'South Residential', 'East Port', 'West Hills'],
      branches: ['Downtown HQ', 'North Hub', 'South Plaza', 'East Wing', 'West Station'],
      categories: ['Retail', 'E-commerce', 'Services', 'Healthcare', 'Education', 'Hospitality', 'Technology', 'Manufacturing'],
      businessTypes: ['Sole Proprietorship', 'Partnership', 'Private Limited', 'Public Limited', 'Non-Profit Organization'],
      resetTimeoutSeconds: 300,
    },
  })

  // 2. Permissions
  const permissionsData = [
    { name: 'DASHBOARD_VIEW', category: 'DASHBOARD', description: 'Access to the administration dashboard' },
    { name: 'dashboard.business.view', category: 'DASHBOARD', description: 'View the business dashboard: transactions and amounts by date and merchant, with export' },
    { name: 'dashboard.technical.view', category: 'DASHBOARD', description: 'View the technical dashboard: payment health, failures, stuck payments, queues and security signals' },
    { name: 'MERCHANT_REGISTER', category: 'MERCHANT', description: 'Register new merchants' },
    { name: 'MERCHANT_APPROVE', category: 'MERCHANT', description: 'Approve merchant registrations' },
    { name: 'SUBSIDIARY_ACCOUNT_REQUEST', category: 'MERCHANT', description: 'Request a subsidiary account for a merchant (maker)' },
    { name: 'SUBSIDIARY_ACCOUNT_APPROVE', category: 'MERCHANT', description: 'Approve or reject subsidiary account requests (checker)' },
    { name: 'PAYMENT_ELIGIBILITY_APPROVE', category: 'MERCHANT', description: 'Approve or reject merchant-submitted payment-eligible customer imports (checker)' },
    { name: 'USER_CREATE', category: 'USER_ROLE', description: 'Create and manage users' },
    { name: 'ROLE_CREATE', category: 'USER_ROLE', description: 'Create roles' },
    { name: 'ROLE_EDIT', category: 'USER_ROLE', description: 'Edit existing roles' },
    { name: 'ROLE_DELETE', category: 'USER_ROLE', description: 'Delete or deactivate roles' },
    { name: 'TRANSACTION_LIMIT_SET', category: 'TRANSACTION', description: 'Set transaction limits' },
    { name: 'TRANSACTION_LIMIT_OVERRIDE', category: 'TRANSACTION', description: 'Override transaction limits' },
    { name: 'CONFIGURATION_MANAGE', category: 'SYSTEM', description: 'Manage system-wide configurations (branches, districts, etc.)' },
    { name: 'AUDIT_LOG_VIEW', category: 'SYSTEM', description: 'View and search audit logs' },
    { name: 'cashback.reconciliation.view', category: 'CASHBACK', description: 'View cashback reconciliation dashboard' },
    { name: 'cashback.reconciliation.retry', category: 'CASHBACK', description: 'Retry failed cashback transactions' },
    { name: 'cashback.reconciliation.export', category: 'CASHBACK', description: 'Export cashback reconciliation reports' },
    { name: 'cashback.reconciliation.manual_review', category: 'CASHBACK', description: 'Move transactions to manual review' },
    { name: 'cashback.reconciliation.manage', category: 'CASHBACK', description: 'Manage cashback reconciliation operations' },
    { name: 'cashback.eligible.view', category: 'CASHBACK', description: "View merchants' cashback eligible customer lists (read-only)" },
    { name: 'payment.reconciliation.view', category: 'TRANSACTION', description: 'View unresolved payments and reconciliation requests' },
    { name: 'payment.reconciliation.request', category: 'TRANSACTION', description: 'Submit an FT from a bank receipt to settle a payment (maker)' },
    { name: 'payment.reconciliation.manage', category: 'TRANSACTION', description: 'Approve or reject payment reconciliation requests (checker)' },
    { name: 'payment.reconciliation.export', category: 'TRANSACTION', description: 'Export payment reconciliation reports' },
    { name: 'mpgs.reconciliation.view', category: 'TRANSACTION', description: 'View open card (MPGS) transactions and their reconciliation requests' },
    { name: 'mpgs.reconciliation.request', category: 'TRANSACTION', description: 'Request that a card transaction be re-checked with the gateway (maker)' },
    { name: 'mpgs.reconciliation.manage', category: 'TRANSACTION', description: 'Approve or reject card reconciliation requests (checker)' },
    { name: 'mpgs.reconciliation.export', category: 'TRANSACTION', description: 'Export card (MPGS) reconciliation reports' },
    { name: 'qr.generation.manage', category: 'MERCHANT', description: 'Manage QR code generation and merchant configuration' },
    { name: 'reward.campaign.view', category: 'REWARD', description: 'View reward campaigns and their payouts' },
    { name: 'reward.campaign.manage', category: 'REWARD', description: 'Create, edit, stop and restart reward campaigns, and retry failed payouts (maker)' },
    { name: 'reward.campaign.approve', category: 'REWARD', description: 'Approve or reject reward campaigns before they start (checker)' },
  ]

  const permissions = []
  for (const p of permissionsData) {
    const perm = await prisma.permission.upsert({
      where: { name: p.name },
      update: { category: p.category, description: p.description },
      create: p,
    })
    permissions.push(perm)
  }

  // 3. Default Roles
  const roles = [
    {
      name: 'Super Admin',
      description: 'Full system access',
      perms: ['DASHBOARD_VIEW', 'dashboard.business.view', 'dashboard.technical.view', 'CONFIGURATION_MANAGE', 'MERCHANT_REGISTER', 'MERCHANT_APPROVE', 'SUBSIDIARY_ACCOUNT_REQUEST', 'SUBSIDIARY_ACCOUNT_APPROVE', 'PAYMENT_ELIGIBILITY_APPROVE', 'USER_CREATE', 'ROLE_CREATE', 'ROLE_EDIT', 'ROLE_DELETE', 'TRANSACTION_LIMIT_SET', 'TRANSACTION_LIMIT_OVERRIDE', 'AUDIT_LOG_VIEW', 'cashback.reconciliation.view', 'cashback.reconciliation.retry', 'cashback.reconciliation.export', 'cashback.reconciliation.manual_review', 'cashback.reconciliation.manage', 'cashback.eligible.view', 'payment.reconciliation.view', 'payment.reconciliation.request', 'payment.reconciliation.manage', 'payment.reconciliation.export', 'mpgs.reconciliation.view', 'mpgs.reconciliation.request', 'mpgs.reconciliation.manage', 'mpgs.reconciliation.export', 'qr.generation.manage', 'reward.campaign.view', 'reward.campaign.manage', 'reward.campaign.approve']
    },

    {
      name: 'Final Approver',
      description: 'Performs final review and activates merchant accounts',
      perms: ['DASHBOARD_VIEW', 'dashboard.business.view', 'MERCHANT_APPROVE', 'SUBSIDIARY_ACCOUNT_APPROVE', 'PAYMENT_ELIGIBILITY_APPROVE']
    },
    {
      name: 'Merchant',
      description: 'Standard merchant access',
      perms: ['DASHBOARD_VIEW']
    }
  ]

  for (const r of roles) {
    const rolePermissions = await prisma.permission.findMany({
      where: { name: { in: r.perms } }
    })

    await prisma.role.upsert({
      where: { name: r.name },
      update: {
        description: r.description,
        permissions: {
          deleteMany: {},
          create: rolePermissions.map(p => ({ permissionId: p.id }))
        }
      },
      create: {
        name: r.name,
        description: r.description,
        permissions: {
          create: rolePermissions.map(p => ({ permissionId: p.id }))
        }
      }
    })
  }

  // 4. Initial Merchant (TechGear Solutions)
  const initialSecret = encryptMerchantSecretAtRest(crypto.randomBytes(32).toString('hex'))
  const merchant = await prisma.merchant.upsert({
    where: { id: 'm1' },
    update: {},
    create: {
      id: 'm1',
      name: 'TechGear Solutions',
      email: 'onboarding@techgear.io',
      password: hashedDefaultPassword,
      jweSecret: initialSecret.ciphertext,
      accountNumber: '1234567890',
      dailyLimit: 50000,
      transactionLimit: 5000,
      dailyCountLimit: 100,
      status: MerchantStatus.ACTIVE,
      businessDescription: 'E-commerce platform selling high-end tech accessories.',
      websiteUrl: 'https://techgear.io',
      callbackUrl: 'https://techgear.io/api/webhook',
      contactName: 'Abebe Kebede',
      contactUsername: '0934567890',
      branchName: 'Downtown HQ',
      district: 'Central Business District',
      category: 'E-commerce',
      businessType: 'Retail',
      riskFactors: [],
      createdAt: new Date(),
    } as any,
  })

  // 5. Create Users for different portals
  const usersToSeed = [
    { email: 'admin@nibteramerchant', name: 'Super Admin', role: UserRole.ADMIN, customRoleName: 'Super Admin' },
    // Merchant login for TechGear Solutions (m1). Log in at /login/merchant
    // using the merchant's contactUsername ("0934567890") as the identifier and
    // the seed password (SEED_DEFAULT_PASSWORD, or the one printed when seeding).
    { email: 'merchant@techgear.io', name: 'TechGear Solutions', role: UserRole.MERCHANT, merchantId: 'm1' },
]

  for (const u of usersToSeed) {
    let customRoleId = null
    if (u.customRoleName) {
      const role = await prisma.role.findUnique({ where: { name: u.customRoleName } })
      customRoleId = role?.id
    }

    await prisma.user.upsert({
      where: { email: u.email },
      update: { customRoleId },
      create: {
        email: u.email,
        name: u.name,
        password: hashedDefaultPassword,
        role: u.role,
        merchantId: u.merchantId,
        customRoleId
      }
    })
  }

  // 4. Transactions
  await prisma.transaction.upsert({
    where: { transactionReference: 'ref_demo_tx1' },
    update: {},
    create: {
      id: 'tx1',
      merchantId: 'm1',
      amount: 450.00,
      status: TransactionStatus.SUCCESS,
      callbackUrl: 'https://techgear.io/api/webhook',
      description: 'Order #8821',
      timestamp: new Date(),
      transactionReference: 'ref_demo_tx1',
      serviceDescription: 'Order #8821',
      transactionTimestamp: new Date(),
      payerPhone: '0912345678',
      userCredentials: { phone: '0912345678', authToken: 'demo_auth_token_tx1' },
    },
  })

  console.log('Seeding finished.')
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
