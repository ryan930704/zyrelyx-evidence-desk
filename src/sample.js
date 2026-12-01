// Fictional demo company "Northwind Analytics". All content is invented for the demo.
export const SAMPLE_DOCS = `# Information Security Policy

All customer data is encrypted at rest using AES-256 and in transit using TLS 1.2 or higher. Encryption keys are managed by our cloud provider's key management service. Customer-managed encryption keys (BYOK) are not currently supported and are on the 2027 roadmap.

Production access requires single sign-on with hardware-key multi-factor authentication. Engineers receive production access only through just-in-time grants that expire after 8 hours. Access reviews are performed every quarter.

Critical vulnerabilities are patched within 7 days and high-severity vulnerabilities within 30 days. An independent firm performs an external penetration test once a year; the most recent test was completed in September 2026.

Background checks are run on all employees where permitted by local law. Security awareness training is required at onboarding and every year after that.

# Data Retention and Privacy

Customer data is deleted within 30 days after contract termination when the customer requests it in writing. Encrypted backups containing customer data are purged within 90 days of termination.

Customer data is hosted in AWS us-east-1 or eu-west-1, chosen by the customer at signup. Data does not leave the selected region, except for support-session metadata.

A current list of sub-processors is published on our trust page. Customers are notified 30 days before a new sub-processor is added. A Data Processing Agreement with Standard Contractual Clauses is available on request, and we have appointed a Data Protection Officer.

# Incident Response Plan

Incidents are classified SEV1 to SEV3, and an on-call engineer covers SEV1 incidents 24 hours a day. Customers are notified of a confirmed breach affecting their data within 72 hours of confirmation.

A post-incident review is completed within 5 business days of every SEV1 or SEV2 incident. The incident response plan is tested through a tabletop exercise twice a year.

# Business Continuity and Compliance

Production runs across three availability zones. Backups run daily, are encrypted, and are retained for 35 days. The recovery point objective is 24 hours and the recovery time objective is 8 hours. Disaster recovery is tested once a year. The uptime commitment is 99.9% per month.

Northwind Analytics holds a SOC 2 Type II report for the audit period ending June 2026. ISO 27001 certification is in progress, with the certification audit scheduled for Q2 2027. The service is not designed for protected health information, and we do not sign Business Associate Agreements.
`;

export const SAMPLE_QUESTIONS = `Is customer data encrypted at rest and in transit?
Do you support customer-managed encryption keys (BYOK)?
How quickly do you notify customers after a confirmed data breach?
Do you hold an ISO 27001 certification?
How long after contract termination is customer data deleted?
Will you sign a HIPAA Business Associate Agreement?
Do you enforce multi-factor authentication for production access?
Do you run a public bug bounty program?`;
