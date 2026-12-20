import crypto from 'node:crypto';
import { getConfig } from '../../config.js';

const config = getConfig();

export class Command {
    constructor (database, connection) {
        this.database = database;
        this.connection = connection;
    }

    command = () => {};

    selectEmails(mailboxEmails, sequence, uid) {
        if (!sequence)
            return [];

        const selectedEmails = new Set();

        for (const part of sequence.split(",")) {
            const range = part.trim();

            if (!range)
                continue;

            if (range.includes(":")) {
                const [startValue, endValue] =
                    range.split(":");

                const start = this.resolveSequenceValue(startValue, mailboxEmails, uid);

                const end = this.resolveSequenceValue(endValue, mailboxEmails, uid);

                if (start === null || end === null)
                    continue;

                const lower = Math.min(start, end);
                const upper = Math.max(start, end);

                for (let i = 0; i < mailboxEmails.length; i++) {
                    const email = mailboxEmails[i];

                    const value = uid ? email.uid : i + 1;

                    if (value >= lower && value <= upper)
                        selectedEmails.add(email);
                }
            } else {
                const value = this.resolveSequenceValue(range, mailboxEmails, uid);

                if (value === null)
                    continue;

                if (uid) {
                    const email = mailboxEmails.find(email => email.uid === value);

                    if (email)
                        selectedEmails.add(email);
                } else {
                    const index = value - 1;

                    if (index >= 0 && index < mailboxEmails.length)
                        selectedEmails.add(mailboxEmails[index]);
                }
            }
        }

        return mailboxEmails.filter(email => selectedEmails.has(email));
    }

    resolveSequenceValue(value, mailboxEmails, uid) {
        value = value.trim();

        if (value === "*") {
            if (mailboxEmails.length === 0)
                return null;

            if (uid)
                return mailboxEmails[mailboxEmails.length - 1].uid;

            return mailboxEmails.length;
        }

        const number = Number(value);

        if (!Number.isInteger(number) || number < 1)
            return null;

        return number;
    }

    flattenArgs(args) {
        const result = [];
        const flatten = (value, depth = 0) => {
            for (const item of value)
                if (Array.isArray(item)) {
                    if (depth > 0)
                        result.push("(");

                    flatten(item, depth + 1);

                    if (depth > 0)
                        result.push(")");
                } else
                    result.push(item);
        };

        flatten(args);
        return result;
    }

    hasFlag(email, flag) {
        const normalized = this.capitalizeFlag(flag);

        return email.flags.some(x => this.capitalizeFlag(x) === normalized);
    }

    capitalize(str) {
        if (!str) return str;
        return str.charAt(0).toUpperCase() + str.slice(1).toLowerCase();
    }

    capitalizeSeparated(str) {
        if (!str) return str;
        return str.split('-').map(part => this.capitalize(part)).join('-');
    }

    capitalizeFlag(str) {
        if (!str) return str;
        return `\\${str.charAt(1).toUpperCase()}${str.slice(2).toLowerCase()}`;
    }

    getContentTransferEncoding(email) {
        /* const charset = email.charset ?? 'utf-8';

        for (const [encoding, charsets] of Object.entries(config.encodings))
            if (charsets.includes(charset.toLowerCase()))
                return encoding; */

        return "quoted-printable";
    }

    checkInHeaders(message, header) {
        if (!header || header === "")
            return false;

        return message.split('\r\n').some(line => line.trim().toLowerCase().startsWith(header.trim().toLowerCase()));
    }

    createRawHeaders(email) {
        const headers = [];
        const lowercaseHeaders = Object.fromEntries(Object.entries(email.headers).map(([key, value]) => [key.toLowerCase(), value]));
        const existing = new Set();

        for (const [key, value] of Object.entries(lowercaseHeaders)) {
            existing.add(key);

            if (key !== "content-type" && key !== "content-transfer-encoding")
                headers.push(`${this.capitalizeSeparated(key)}: ${value}`);
        }

        const addIfMissing = (key, value) => {
            if (!existing.has(key) && value != null) {
                headers.push(`${this.capitalizeSeparated(key)}: ${value}`);

                existing.add(key);
            }
        };

        addIfMissing("from", email.mail_from);
        addIfMissing("to", email.mail_to?.join(", "));
        addIfMissing("reply-to", email.reply_to?.join(", "));

        if (email.cc && email.cc.length)
            addIfMissing("cc", email.cc?.join(", "));

        if (email.bcc && email.bcc.length)
            addIfMissing("bcc", email.bcc?.join(", "));

        addIfMissing("subject", email.subject);
        addIfMissing("message-id", email.message_id);
        addIfMissing("date", new Date(Number(email.time)).toUTCString());
        addIfMissing("priority", email.priority);
        addIfMissing("references", email.email_references);
        addIfMissing("in-reply-to", email.in_reply_to);
        addIfMissing("received", email.received);
        addIfMissing("mime-version", email.mime_version);

        const contentType = lowercaseHeaders['content-type'] || email.content_type;

        headers.push(`Content-Type: ${contentType}; charset=${email.charset ?? "UTF-8"}${contentType.startsWith("multipart") ? `; boundary="${email.boundary}"` : ""}`);
        headers.push(`Content-Transfer-Encoding: ${this.getContentTransferEncoding(email)}`);

        return headers.join("\r\n");
    }

    async createRawEmail(email) {
        const headers  = this.createRawHeaders(email);

        return `${headers}\r\n\r\n${email.content}`;
    }

    randStr(len) {
        return crypto.randomBytes(len).toString('base64url').slice(0, len);
    }

    quoteIMAP(value) {
        if (value === null || value === undefined)
            return "NIL";

        return `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n]/g, " ")}"`;
    }
}