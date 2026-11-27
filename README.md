# PROJECT DEVELOPMENT REQUEST
## Centralized Multi-Branch Retail POS, Inventory Management & E-Commerce Platform

**Project Type:** Full-Stack Enterprise Retail Software Development  
**Business Type:** Clothing Retail Brand  
**Physical Branches:** 4  
**Virtual Branches:** 1 (Online Store)  
**Administrative Offices:** 1 (Accounting & Management)  
**Development Approach:** Custom Software, Modular Architecture  
**Project Status:** Approved for Full Legacy System Replacement

---

# 1. PROJECT OVERVIEW

We need to design, develop, test, and deploy a complete retail management ecosystem for a clothing brand operating four physical stores and one central accounting office.

The business currently operates using an outdated Microsoft Visual FoxPro POS system that was last updated in 2007.

The existing system has several serious limitations:

- Each branch operates independently with a local database.
- No central database or synchronization exists.
- Inventory records are transferred manually to the accounting office using USB drives at the end of each month.
- The POS does not properly classify clothing products by size, color, or variant.
- The system occasionally records completed purchases without deducting the sold products from inventory.
- Inventory discrepancies create accounting problems and disputes with employees.
- There is no customer database.
- There is no customer purchase history or loyalty functionality.
- The existing application is closed-source and no longer maintained.
- The company cannot reliably sell existing physical inventory through an online shop.

The company has approved a complete replacement of its existing POS infrastructure.

**Our objective is to build a modern, reliable, centralized, scalable platform that connects physical stores, online sales, inventory, customers, and accounting into a single ecosystem.**

The system must be designed to eliminate inconsistent inventory updates, provide reliable transaction records, and enable online sales without overselling products already purchased in physical branches.

---

# 2. SYSTEM ARCHITECTURE

Build the platform using a centralized, cloud-hosted backend with PostgreSQL as the authoritative database.

All applications must communicate through a secure API.

The system will consist of the following applications:

### Application A — Physical Store POS

One standardized POS web application deployed at all four physical branches.

Each POS identifies its assigned branch and processes sales against that branch's physical inventory.

### Application B — Management & Administration Dashboard

A web application for administrators and branch managers to manage products, stock, employees, permissions, transfers, pricing, and online inventory publication.

### Application C — Accounting Dashboard

A web application allowing the accounting office to view consolidated sales, inventory movements, cash register reconciliation, financial summaries, and transaction history.

### Application D — Custom E-Commerce Storefront

A fully custom shopping website integrated directly with the central platform.

The website must use centrally controlled stock availability and reservation workflows.

### Application E — Customer Portal

A customer-facing account system containing profiles, order history, purchase history, and account information.

The architecture should support a future loyalty application without requiring major changes.

**Architectural requirement:** Use a modular monolith for the first implementation rather than unnecessary microservices.

---

# 3. TECHNOLOGY STACK

The proposed technology stack is:

**Backend**
- Node.js with NestJS
- TypeScript
- PostgreSQL
- Prisma, Drizzle, or carefully structured SQL repositories
- Redis where justified for caching, queues, or short-lived coordination
- Background job processing
- REST APIs documented using OpenAPI

**Frontend**
- React with TypeScript for POS and administration
- Next.js for the custom e-commerce website
- Responsive interfaces
- Shared component library where appropriate

**Hardware Integration**
- Browser-compatible barcode scanners
- Local hardware bridge or desktop wrapper when necessary
- Tauri or Electron if native peripheral integration is required
- Existing receipt printers and cash drawers where compatible

**Infrastructure**
- Managed cloud hosting
- Managed PostgreSQL database
- HTTPS/TLS
- Object storage for product images
- Automated backups
- Centralized logs, error monitoring, and alerting
- Separate development, staging, and production environments
- containerized applications using Docker
- Orchestration kubernetis to insure uptime

Technology substitutions must be justified before implementation.

---

# 4. BRANCH AND INVENTORY STRUCTURE

The system will support five logical sales channels.

**Physical branches**
- Branch 1
- Branch 2
- Branch 3
- Branch 4

**Virtual sales channel**
- Branch 5 — Online Store

Each physical branch maintains its own actual inventory.

The online store behaves as a virtual fifth branch, with access to inventory from the four physical stores.

However, the online store must never maintain duplicated physical inventory.

Instead, online stock availability must be dynamically calculated from administrator-approved physical branches.

### Administrator Inventory Publication Controls

Administrators must be able to:

- Publish individual products online.
- Publish selected sizes and colors.
- Publish entire product categories.
- Bulk-publish selected products.
- Publish all eligible products.
- Choose which physical branches provide online inventory.
- Enable one, several, or all four branches.
- Disable a branch as an online source.
- Unpublish products.
- Configure online availability buffers when required.
- View the calculated online stock quantity.

Example:

A black hoodie in size M has:

- Branch 1: 5 available units
- Branch 2: 3 available units
- Branch 3: 2 available units
- Branch 4: 7 available units

If the administrator enables all branches, the online store can advertise up to 17 sellable units, subject to reservations and safety buffers.

If only Branches 1 and 3 are enabled, online availability becomes 7 units.

These quantities must update when physical sales, reservations, returns, transfers, or stock adjustments affect eligible inventory.

The administrator's publication preferences must not alter actual physical stock balances.

---

# 5. PRODUCT CATALOG MANAGEMENT

The new system must introduce a proper catalog.

Each product should support:

- Product name
- Internal product identifier
- Product description
- Category and subcategory
- Brand
- Product images
- SKU
- Barcode
- Size
- Color
- Other optional attributes
- Cost
- Retail price
- Currency
- Tax classification
- Availability status
- Online publication status

### Product Variants

A product can have multiple combinations of size, color, or other attributes.

For example:

**Product:** Classic Cotton T-Shirt

Variants:
- Black / Small
- Black / Medium
- Black / Large
- White / Small
- White / Medium
- White / Large

Each independently stocked variant must have a unique SKU.

Inventory must be tracked at the variant level and separately for every physical branch.

### Barcode System

Support both existing manufacturer barcodes and internally generated barcodes.

Requirements:

- Scan existing compatible product barcodes.
- Generate unique internal barcodes.
- Print barcode labels.
- Support multiple valid barcodes referring to the same variant.
- Prevent ambiguous barcode assignments.
- Allow rapid product lookup.
- Provide an efficient product-labeling workflow.

The system must not confuse products simply because they share the same price.

---

# 6. CENTRAL INVENTORY ENGINE

Develop a transactional inventory management engine.

This is the most important component of the entire system.

The engine must maintain accurate balances per product variant and physical branch.

Track:

- On-hand stock
- Reserved stock
- Quarantined/unavailable stock
- Available-to-sell stock
- Incoming stock
- Outgoing transfers
- Stock adjustments
- Returns
- Physical inventory counts

Availability calculation:

**Available Stock = On-Hand Stock − Reserved Stock − Quarantined Stock**

Online availability must additionally respect source-branch permissions and configured buffers.

### Inventory Movement Ledger

Every inventory-changing operation must generate an auditable movement record.

Required movement types include:

- Opening balance
- POS sale
- Online fulfillment
- Customer return
- Supplier receiving
- Branch transfer dispatch
- Branch transfer receipt
- Manual adjustment
- Damaged merchandise
- Stocktake correction

Each movement should contain:

- Unique movement ID
- Product variant
- Physical branch
- Quantity change
- Movement type
- Source transaction reference
- Employee or system actor
- Timestamp
- Relevant reason or approval reference

Movement history must be append-only.

Corrections must be recorded as additional transactions rather than silently editing historical movements.

---

# 7. TRANSACTION INTEGRITY

A completed POS sale must never be saved without the corresponding inventory deduction.

Use PostgreSQL transactions to guarantee that related database operations either succeed together or fail together.

### Required Checkout Behavior

When a cashier completes a cash sale:

1. Validate the cart.
2. Verify product variants.
3. Verify the cashier's branch.
4. Verify sufficient available inventory.
5. Create the sale and sale items.
6. Record the cash payment.
7. Record the customer's phone number/email for future purposes and data collection
8. Deduct inventory.
9. Generate movement records.
10. Commit the complete database transaction.
11. Return confirmation to the POS.
12. Generate/print the receipt.

If any required database operation fails, roll back the complete transaction.

### Concurrency Protection

The system must safely handle simultaneous transactions.

Example:

One unit remains in Branch 2.

At the same moment:
- A cashier attempts to sell it.
- An online customer attempts to reserve it.

Only one operation may successfully claim the unit.

Use transactional row locking, conditional stock updates, and a consistent lock order.

### Idempotency

Every critical mutation must support safe retries.

Examples:

- POS sale submission
- Online order creation
- Payment processing
- Payment webhooks
- Reservation creation
- Reservation release
- Inventory adjustment
- Fulfillment confirmation

Repeated requests must not create duplicate sales, payments, or inventory deductions.

---

# 8. PHYSICAL POS APPLICATION

Create a cashier-focused POS web interface designed for speed, clarity, and reliability.

### POS Features

- Employee authentication
- Branch assignment
- Barcode scanning
- Manual product search
- Product variant selection
- Shopping cart
- Quantity modification
- Discounts with permission controls
- Cash payments
- Card payment recording/integration
- Mixed payments if approved by the business
- Automatic inventory deduction
- Receipt generation
- Receipt printing
- Receipt reprinting
- Cash drawer integration
- Customer attachment to transactions
- Returns
- Exchanges
- Transaction search
- Sale history
- Stock lookup
- Other-branch availability lookup
- Cashier shifts
- Opening cash balance
- Closing cash balance
- End-of-day reconciliation

### Internet Requirement

The POS will operate in online-only mode.

Every completed sale requires confirmation from the central backend.

If connectivity is unavailable:

- Show a clear connection warning.
- Prevent unconfirmed checkout completion.
- Do not create a misleading successful-sale receipt.
- Preserve non-committed cart information where practical.
- Allow safe transaction-status recovery after reconnecting.
- Avoid duplicate transaction submission.

No independent offline stock deductions are permitted in the initial release.

---

# 9. ONLINE STORE

Build a fully custom e-commerce platform integrated with the central backend.

### Storefront Requirements

- Homepage
- Product categories
- Product listing pages
- Product detail pages
- Size and color selection
- Product images
- Search
- Filtering
- Sorting
- Shopping cart
- Customer registration
- Customer login
- Guest checkout if approved
- Shipping address management
- Checkout
- Payment gateway integration
- Order confirmation
- Order history
- Order status tracking
- Returns and cancellation workflow
- Responsive mobile design
- SEO-friendly product pages

### Inventory Integration

The website must retrieve available inventory using the central platform.

It must not independently create stock quantities or authorize inventory deductions.

### Checkout Reservation Process

When an online customer checks out:

1. Validate the cart.
2. Confirm that each item is published online.
3. Determine eligible source branches.
4. Check available inventory.
5. Allocate quantities to physical branches.
6. Atomically reserve the required stock.
7. Create a checkout/payment attempt.
8. Process payment.
9. Confirm the order when payment succeeds.
10. Release reservations when checkout fails or expires, according to controlled rules.
11. Notify the appropriate fulfillment branch or branches.

Delayed payment callbacks must be reconciled safely.

The system must not assume an online payment failed simply because the browser closed.

---

# 10. ONLINE ORDER FULFILLMENT

Online orders may require stock from more than one physical branch.

The allocation engine should prefer a single branch when possible.

If a single branch cannot fulfill the complete request, the system should support multi-branch allocations.

Example:

An online customer orders five medium black hoodies.

- Branch 1 can provide 2.
- Branch 4 can provide 3.

The system should reserve two units at Branch 1 and three units at Branch 4.

The admin dashboard must show which branch is responsible for each allocation.

### Fulfillment Workflow

Support:

- Order received
- Payment pending
- Payment confirmed
- Stock reserved
- Picking
- Packing
- Ready for dispatch
- Dispatched
- Delivered/collected
- Cancelled
- Returned
- Reconciliation required

Physical inventory must be deducted when reserved items are physically dispatched or handed over, rather than again at payment confirmation.

Reservations must be consumed atomically with fulfillment stock deduction.

The system should support future delivery-provider integration and branch-to-branch consolidation.

---

# 11. BRANCH TRANSFERS

Create a controlled stock transfer workflow.

A transfer should move through:

1. Transfer request
2. Approval
3. Picking
4. Dispatch
5. In transit
6. Destination receipt
7. Completion

Stock must leave the source branch at dispatch and enter the destination branch upon confirmed receipt.

Discrepancies between dispatched and received quantities must be recorded for investigation.

Support partial receipt and authorized transfer corrections.

---

# 12. STOCKTAKES AND INVENTORY RECONCILIATION

Develop tools for physical inventory counting and variance investigation.

Features:

- Full branch stocktake
- Partial/category stocktake
- Barcode-based counting
- Expected quantity
- Counted quantity
- Variance calculation
- Investigation notes
- Adjustment approval
- Final reconciliation
- Exportable stocktake reports

A variance must not automatically imply employee wrongdoing.

The system should help management investigate missing or excess stock using historical sales, transfers, receipts, returns, and adjustments.

Define a safe policy for transactions occurring while counts are in progress, including inventory freeze or snapshot rules.

---

# 13. ACCOUNTING & MANAGEMENT

Develop a centralized dashboard accessible to authorized accounting and management employees.

### Reporting

- Daily sales
- Monthly sales
- Revenue per branch
- Consolidated revenue
- Online revenue
- Payment method summaries
- Cash register reconciliation
- Discounts
- Refunds
- Returns
- Inventory value
- Product sales performance
- Branch inventory comparison
- Stock discrepancies
- Inventory movement history
- Employee transaction audit
- Exportable CSV/Excel reports

Financial reports must distinguish the sales channel from the physical location that supplied inventory.

For example, an online order fulfilled by Branch 3 should count toward online sales revenue while showing Branch 3 as the stock source.

This prevents online transactions from distorting physical branch POS revenue reports.

Accounting integration, tax treatment, currency handling, and fiscal receipt requirements must be confirmed with the company's accountant before production launch.

---

# 14. CUSTOMER DATABASE

Create a centralized customer database.

Customers must be recognizable across physical and online purchases.

Store:

- Customer ID
- Name
- Verified contact information
- Optional phone number
- Email
- Addresses
- Purchase history
- Online orders
- Store purchases
- Returns
- Account creation date
- Relevant communication consent

Allow cashiers to attach a customer to a POS sale.

Provide safe procedures for customer identification, duplicate merging, and account access.

### Future Loyalty System

Design the database so loyalty can later be introduced.

Future capabilities may include:

- Points
- Rewards
- Redemption
- Membership tiers
- Promotions
- Referral incentives
- Customer mobile application

**Do not implement the loyalty rewards engine in the initial production scope.**

---

# 15. USER ROLES AND PERMISSIONS

Implement role-based access control.

Required roles:

**Cashier:** Checkout, permitted returns, customer lookup, own shift information.

**Branch Manager:** Branch inventory, staff supervision, transfer requests, permitted discounts, stocktakes.

**Accountant:** Consolidated reporting, reconciliation, financial exports, approved adjustments,tax calculation (11% adjustable by admin).

**Administrator:** Catalog management, pricing, online publication, user management, system configuration, and required approvals.

**Online Customer:** Personal account, orders, profile, and permitted returns.

Permissions must be enforced by the backend, not only by hiding frontend buttons.

Employees must not be able to access or modify unauthorized branches.

---

# 16. DATABASE REQUIREMENTS

Use PostgreSQL with carefully designed relational integrity.

Core entity groups should include:

**Identity**
- users
- roles
- permissions
- user_roles
- branch_assignments

**Products**
- products
- product_variants
- variant_barcodes
- categories
- product_images
- product_prices

**Locations and Stock**
- stock_locations
- sales_channels
- inventory_balances
- inventory_operations
- inventory_movements
- stock_reservations

**Online Publishing**
- online_listings
- online_listing_sources
- online_stock_buffers

**Sales**
- pos_sales
- pos_sale_items
- registers
- register_sessions
- orders
- order_items

**Fulfillment**
- order_allocations
- fulfillments
- fulfillment_items

**Operations**
- stock_transfers
- stock_transfer_items
- stock_counts
- stock_count_items
- stock_adjustments
- stock_receipts

**Finance**
- payments
- payment_attempts
- payment_events
- refunds
- returns

**Customers**
- customers
- customer_contacts
- customer_addresses

**Reliability**
- idempotency_records
- audit_events
- outbox_events

Final schema design must include foreign keys, uniqueness constraints, check constraints, appropriate indexes, concurrency protection, and safe migration procedures.

Validate all schema changes against the agreed inventory business rules.

---

# 17. API REQUIREMENTS

Design versioned REST APIs.

Example API categories:

- `/v1/auth`
- `/v1/products`
- `/v1/variants`
- `/v1/barcodes`
- `/v1/inventory`
- `/v1/pos`
- `/v1/orders`
- `/v1/checkouts`
- `/v1/payments`
- `/v1/fulfillments`
- `/v1/transfers`
- `/v1/stock-counts`
- `/v1/customers`
- `/v1/reports`
- `/v1/admin`

All APIs must have:

- Request validation
- Consistent response structures
- Structured error responses
- Authentication
- Authorization
- Idempotency where required
- Pagination
- Filtering
- Auditability of sensitive operations
- OpenAPI documentation

Critical financial and inventory operations must never depend on frontend validation alone.

---

# 18. SECURITY REQUIREMENTS

Implement:

- HTTPS everywhere
- Secure password hashing
- Server-side session/token validation
- Role-based access control
- Branch-scoped authorization
- Secure secret management
- Input validation
- Rate limiting
- Payment webhook signature verification
- Data access logging
- Audit trails
- Encryption of sensitive data where appropriate
- Automated encrypted backups
- Backup restoration testing
- Database migration controls
- Dependency vulnerability scanning

Avoid storing raw payment card details.

Use a supported payment service provider and its recommended tokenization or hosted-checkout methods.

---

# 19. DEVELOPMENT PROCESS

The project should be developed in defined phases.

## Phase 1 — Discovery & Planning

- ~~Inspect all four branches.~~
- ~~Audit the existing computers and peripherals.~~
- ~~Document cashier workflows.~~
- ~~Document accounting operations.~~
- ~~Define product categorization standards.~~
- ~~Determine barcode-labeling requirements.~~
- ~~Confirm payments, taxes, currency, and delivery rules.~~
- ~~Finalize outstanding business decisions.~~
- ~~Establish the implementation backlog.~~

~~**Deliverable:** Approved functional and technical specification.~~
Done

## Phase 2 — Engineering Foundation

- Create Git repositories or monorepo.
- Establish branching and review rules.
- Configure development environments.
- Set up NestJS backend.
- Configure PostgreSQL.
- Validate and execute database migrations.
- Configure CI/CD.
- Configure authentication and permissions.
- Establish testing and logging infrastructure.

**Deliverable:** Secure, deployable application foundation.

## Phase 3 — Catalog & Inventory Engine

- Implement products and variants.
- Implement barcode management.
- Implement physical locations.
- Implement inventory balances.
- Implement inventory movements.
- Implement transactional posting.
- Implement concurrency protection.
- Implement stock receiving and opening balances.
- Write automated inventory tests.

**Deliverable:** Reliable, tested inventory engine.

## Phase 4 — POS Development

- Build cashier interface.
- Implement barcode scanning.
- Implement cart management.
- Implement atomic checkout.
- Implement register sessions.
- Implement receipts and hardware integration.
- Implement returns.
- Implement customer attachment.
- Test failed transactions and retries.

**Deliverable:** Functional POS for a single physical branch.

## Phase 5 — Retail Administration

- Implement branch dashboards.
- Implement stock transfers.
- Implement physical stock counts.
- Implement stock adjustments.
- Implement employee permissions.
- Implement consolidated accounting reports.
- Implement audit tools.

**Deliverable:** Complete multi-branch retail operations capability.

## Phase 6 — Physical Branch Deployment

- Create verified opening inventory.
- Configure all branch POS installations.
- Perform controlled pilot deployment.
- Train cashiers and managers.
- Verify daily reconciliation.
- Roll out progressively across all four branches.
- Resolve discrepancies before retiring the old POS.

**Deliverable:** Four operational branches using the new system.

## Phase 7 — Online Store Development

- Build custom storefront.
- Integrate product catalog.
- Implement admin publishing controls.
- Implement online stock calculation.
- Implement reservations.
- Integrate payment gateway.
- Implement order allocation.
- Implement fulfillment.
- Implement customer accounts.
- Test simultaneous physical and online checkout.

**Deliverable:** Online store connected to real physical inventory.

## Phase 8 — Testing & Production Hardening

- Unit tests
- Integration tests
- End-to-end tests
- Hardware tests
- Concurrency tests
- Payment reconciliation tests
- Security tests
- Performance tests
- Backup and restoration tests
- Failure recovery tests
- User acceptance testing

**Deliverable:** Production-approved platform.

## Phase 9 — Launch & Support

- Deploy production services.
- Configure monitoring and alerts.
- Complete final inventory verification.
- Conduct launch checklist.
- Provide operational support.
- Establish incident procedures.
- Train administrators.
- Deliver system documentation.
- Establish maintenance and update procedures.

**Deliverable:** Live, supported retail platform.

---

# 20. MANDATORY ACCEPTANCE TESTS

Before production approval, the system must demonstrate:

1. A completed POS sale always produces the correct stock deduction.
2. Failed database transactions cannot produce partially saved sales.
3. Two simultaneous buyers cannot claim the same final unit.
4. Repeated POS submissions cannot duplicate transactions.
5. Online reservations reduce sellable availability immediately.
6. Online publishing respects administrator-selected branches.
7. Disabling a branch online doesn't erase existing allocations.
8. Cancelled reservations release inventory correctly.
9. Delayed payment notifications are handled safely.
10. Fulfillment cannot deduct the same reserved inventory twice.
11. Branch transfers do not duplicate or lose units.
12. Damaged returns do not automatically become sellable stock.
13. Inventory adjustments remain auditable.
14. Unauthorized employees cannot modify protected data.
15. Incorrect barcodes cannot silently select the wrong variant.
16. Loss of internet prevents falsely confirmed POS sales.
17. Printer failures do not duplicate sales.
18. Accounting reports reconcile with recorded transactions.
19. Database backups can be restored successfully.
20. All four branches can operate against the centralized platform without inventory inconsistencies under tested concurrent workloads.

---

# 21. REQUIRED PROJECT DELIVERABLES

The developer must deliver:

- Complete source code
- Database schema and migrations
- Backend application
- POS application
- Administration dashboard
- Accounting dashboard
- Custom online storefront
- Customer account system
- Hardware integration components
- API documentation
- Database ERD
- Environment configuration examples
- Automated test suites
- CI/CD configuration
- Deployment documentation
- Monitoring and backup procedures
- Staff training materials
- System administration manual
- Operational incident runbooks
- Production handover documentation

All source code and infrastructure ownership arrangements must be clearly established in the project contract.

---

# 22. PROJECT MANAGEMENT REQUIREMENTS

Use an iterative development process with milestone-based delivery.

Every development task must have:

- Unique ticket ID
- Description
- Assigned owner
- Dependencies
- Priority
- Acceptance criteria
- Tests
- Review status
- Completion status

Maintain separate development, staging, and production environments.

Every production change must pass code review and relevant automated tests.

No major feature should be declared complete solely because its frontend appears functional.

For inventory and payment features, backend integration tests and transaction failure tests are mandatory.

---

# 23. NON-NEGOTIABLE SYSTEM PRINCIPLES

The entire platform must follow these principles:

**One source of truth:** PostgreSQL maintains authoritative inventory and transaction state.

**No duplicated online inventory:** Virtual Branch 5 always references physical stock held in Branches 1–4.

**No partial sales:** Sales and their database inventory effects must be transactionally consistent.

**No overselling through concurrent checkout:** Reservations and POS sales must compete safely for actual availability.

**No unexplained stock changes:** Inventory movements must be traceable.

**No silent transaction duplication:** Critical operations must be idempotent.

**No unauthorized cross-branch access:** Permissions must be enforced server-side.

**No false success during outages:** The POS must confirm transaction status before reporting a completed checkout.

**No unverified payment assumptions:** Gateway confirmations and reconciliation must govern payment state.

**No unnecessary architecture complexity:** Prefer maintainable modular services over premature microservices.

---

# 24. FINAL OBJECTIVE

Deliver a complete, reliable retail software platform that replaces the company's legacy POS infrastructure and creates a unified operational foundation for its four physical branches, accounting office, and custom online store.

The new platform must provide accurate variant-level inventory, trustworthy transaction records, centralized reporting, controlled online stock publication, and seamless coordination between online and physical sales.

The system must be modular enough to support additional branches, future loyalty rewards, mobile applications, advanced analytics, and other integrations without redesigning its core inventory architecture.

**The project's highest priority is inventory correctness and operational reliability. E-commerce and customer experience must be built on top of that reliable foundation—not independently of it.**

