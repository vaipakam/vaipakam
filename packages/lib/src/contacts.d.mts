export declare const SUPPORT_EMAIL: 'helpdesk@vaipakam.com';
export declare const SECURITY_EMAIL: 'security@vaipakam.com';
export declare const CONTACT_VARIABLES: Readonly<{ supportEmail: string; securityEmail: string }>;
export declare function fillContacts(text: string): string;
export declare function supportMailto(opts?: { subject?: string; body?: string }): string;
