import { Command } from "./command.js";
import STATES from "../imapStates.js";

export class FetchCommand extends Command {
    command = async (tag, args, options = {}) => {
        const uid = options.uid ?? false;

        if (this.connection.state == STATES.NOT_AUTHENTICATED)
            return this.connection.send(`${tag} NO Please Authenticate First`);

        if (this.connection.state != STATES.SELECTED)
            return this.connection.send(`${tag} NO Select a mailbox first`);

        if (args.length < 2)
            return this.connection.send(`${tag} BAD FETCH requires sequence and data`);

        const sequence = args[0];
        const dataItem = this.flattenArgs(args.slice(1)).join(" ");

        const mailboxEmails = await this.database.getMailboxEmailsNoContent(this.connection.user.email, this.connection.mailbox.uid);
        const selectedEmails = this.selectEmails(mailboxEmails, sequence, uid);

        const sequenceNumbers = new Map(mailboxEmails.map((email, index) => [email, index + 1]));
        const bodyMatch = dataItem.match(/BODY(?:\.PEEK)?\[((?:\d+|\d+\.\d+)|TEXT|HEADER|HEADER\.FIELDS|HEADER\.FIELDS\.NOT|)(?:\s*\(\s*([^)]*?)\s*\)\s*)?\](?:<(\d+)(?:\.(\d+))?>)?/i);
        const needsContent = /\bRFC822(?:\.SIZE)?\b/i.test(dataItem) || /\bBODY(?:\.PEEK)?\[\s*(?:|\d+(?:\.\d+)*|TEXT)\s*\]/i.test(dataItem) || /\bBODYSTRUCTURE\b/i.test(dataItem);

        for (const email of selectedEmails) {
            let content = null;
            let raw = null;

            if (needsContent) {
                content = await this.database.getEmailContent(email.email_id);
                email.content = content;

                raw = await this.createRawEmail(email);
            }

            const sequenceNumber = sequenceNumbers.get(email);
            const responseParts = [];

            if (uid || /\bUID\b/i.test(dataItem))
                responseParts.push(`UID ${email.uid}`);

            if (/\bFLAGS\b/i.test(dataItem)) {
                const flags = Array.isArray(email.flags) ? email.flags.join(" ") : "";

                responseParts.push(`FLAGS (${flags})`);
            }

            if (/\bRFC822\.SIZE\b/i.test(dataItem)) {
                let size = Buffer.byteLength(raw, "utf8");

                responseParts.push(`RFC822.SIZE ${size}`);
            }

            if (bodyMatch) {
                const req = bodyMatch[1];

                if (req == "") {
                    const size = Buffer.byteLength(raw, "utf8");

                    responseParts.push({type: "literal", name: "BODY[]", data: raw, size});
                } else if (req == "TEXT") {
                    const hasPartial = bodyMatch[3] !== undefined;
                    const start = hasPartial ? Number(bodyMatch[3]) : 0;

                    const requestedLength = bodyMatch[3] !== undefined ? Number(bodyMatch[4]) : content.length - start;
                    const text = content.slice(start, start + requestedLength);
                    const size = Buffer.byteLength(text, "utf8");

                    responseParts.push({type: "literal", name: hasPartial ? `BODY[TEXT]<${start}>` : "BODY[TEXT]", data: text, size});
                } else if (req == "HEADER") {
                    const headers = this.createRawHeaders(email);
                    const hasPartial = bodyMatch[3] !== undefined;
                    const start = hasPartial ? Number(bodyMatch[3]) : 0;

                    const requestedLength = bodyMatch[3] !== undefined ? Number(bodyMatch[4]) : Buffer.byteLength(headers, "utf8") - start;
                    const text = Buffer.from(headers, "utf8").subarray(start, start + requestedLength).toString("utf8");
                    const size = Buffer.byteLength(text, "utf8");

                    responseParts.push({type: "literal", name: hasPartial ? `BODY[HEADER]<${start}>` : "BODY[HEADER]", data: text, size});
                } else if (req == "HEADER.FIELDS") {
                    const requestedHeaders = bodyMatch[2].split(/\s+/).filter(Boolean);
                    const headers = this.createRequestedHeaders(email, requestedHeaders);
                    const size = Buffer.byteLength(headers, "utf8");

                    responseParts.push({type: "literal", name: `BODY[HEADER.FIELDS (${requestedHeaders.join(" ")})]`, data: headers, size});
                } else if (req == "HEADER.FIELDS.NOT") {
                    const requestedHeaders = bodyMatch[2].split(/\s+/).filter(Boolean);
                    const headers = this.createRawHeaders(email);

                    let out_headers = "";
                    const requested = new Set(requestedHeaders.map(header => header.toLowerCase()));

                    for (const header of headers.split("\r\n")) {
                        const name = header.slice(0, header.indexOf(":")).toLowerCase();

                        if (name && !requested.has(name))
                            out_headers += `${header}\r\n`;
                    }

                    const size = Buffer.byteLength(out_headers, "utf8");
                    responseParts.push({type: "literal", name: `BODY[HEADER.FIELDS.NOT (${requestedHeaders.join(" ")})]`, data: out_headers, size});
                } else if (/^\d+(?:\.\d+)*$/.test(req)) {
                    // Select body part.
                    const body = raw;

                    const parts = this.parseMimeParts(body, email.boundary);
                    const part = this.getMimeSection(parts, req);

                    if (part) {
                        const hasPartial = bodyMatch[3] !== undefined;
                        const start = hasPartial ? Number(bodyMatch[3]) : 0;

                        const content = part.content;
                        const text = hasPartial ? content.slice(start, start + Number(bodyMatch[4])) : content;

                        const size = Buffer.byteLength(text, "utf8");
                        responseParts.push({type: "literal", name: hasPartial ? `BODY[${req}]<${start}>` : `BODY[${req}]`, data: text, size});
                    }
                }
            }

            if (/\bRFC822\b/i.test(dataItem) && !/\bRFC822\.SIZE\b/i.test(dataItem)) {
                const size = Buffer.byteLength(raw, "utf8");

                responseParts.push({type: "literal", name: "RFC822", data: raw, size});
            }

            if (/\bINTERNALDATE\b/i.test(dataItem)) {
                const dateObj = new Date(email.time);
                const day = String(dateObj.getUTCDate()).padStart(2, '0');
                const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
                const month = months[dateObj.getUTCMonth()];
                const year = dateObj.getUTCFullYear();
                const hours = String(dateObj.getUTCHours()).padStart(2, '0');
                const minutes = String(dateObj.getUTCMinutes()).padStart(2, '0');
                const seconds = String(dateObj.getUTCSeconds()).padStart(2, '0');
                
                responseParts.push(`INTERNALDATE "${day}-${month}-${year} ${hours}:${minutes}:${seconds} +0000"`);
            }

            if (/\bENVELOPE\b/i.test(dataItem)) {
                const dateStr = new Date(email.time).toUTCString();
                const subject = email.subject ? `"${email.subject}"` : "NIL";
                const msgId = email.message_id ? `"${email.message_id}"` : "NIL";

                const parseAddress = (addrStr) => {
                    if (!addrStr) return "NIL";

                    const match = addrStr.match(/(?:"?([^"<]*)"?\s+)?<?([^@>]+)@([^>]+)>?/);
                    if (!match) return "NIL";

                    const name = match[1] ? `"${match[1]}"` : "NIL";
                    return `((${name} NIL "${match[2]}" "${match[3]}"))`;
                };

                const fromArr = parseAddress(email.mail_from);
                const toArr = parseAddress(email.mail_to);
                
                responseParts.push(`ENVELOPE ("${dateStr}" ${subject} ${fromArr} ${fromArr} ${fromArr} ${toArr} NIL NIL NIL ${msgId})`);
            }

            if (/\bBODYSTRUCTURE\b/i.test(dataItem)) {
                const structure = this.createBodyStructure(raw);

                responseParts.push(`BODYSTRUCTURE ${structure}`);
            }

            this.connection.sendRaw(`* ${sequenceNumber} FETCH (`);

            const normalParts = responseParts.filter(part => typeof part === "string");
            const literalParts = responseParts.filter(part => part.type === "literal");
            let first = true;

            for (const part of normalParts) {
                if (!first)
                    this.connection.sendRaw(" ");

                this.connection.sendRaw(part);
                first = false;
            }

            for (const part of literalParts) {
                if (!first)
                    this.connection.sendRaw(" ");

                this.connection.sendRaw(`${part.name} {${part.size}}\r\n`);
                this.connection.sendRaw(part.data);

                first = false;
            }

            if (literalParts.length > 0)
                this.connection.sendRaw(" )\r\n");
            else
                this.connection.sendRaw(")\r\n");
        }

        this.connection.send(`${tag} OK FETCH completed`);
    };

    createRequestedHeaders(email, requestedHeaders) {
        let headers = "";
        const lowercaseHeaders = Object.fromEntries(Object.entries(email.headers).map(([key, value]) => [key.toLowerCase(), value]));

        for (const requestedHeader of requestedHeaders) {
            const header = requestedHeader.toLowerCase();

            if (lowercaseHeaders[header] && header !== "content-type" && header !== "content-transfer-encoding")
                headers += `${this.capitalizeSeparated(header)}: ${lowercaseHeaders[header]}\r\n`;

            else if (header === "from")
                headers += `From: ${email.mail_from}\r\n`;

            else if (header === "to")
                headers += `To: ${email.mail_to.join(",")}\r\n`;

            else if (header === "cc" && email.cc && email.cc.length > 0)
                headers += `Cc: ${email.cc.join(", ")}\r\n`;

            else if (header === "bcc" && email.bcc && email.bcc.length > 0)
                    headers += `Bcc: ${email.bcc.join(", ")}\r\n`;

            else if (header === "subject" && email.subject)
                headers += `Subject: ${email.subject}\r\n`;

            else if (header === "date" && email.time)
                headers += `Date: ${new Date(email.time).toUTCString()}\r\n`;

            else if (header === "message-id" && email.message_id)
                    headers += `Message-ID: ${email.message_id}\r\n`;

            else if (header === "priority" && email.priority)
                headers += `Priority: ${email.priority}\r\n`;

            else if (header === "x-priority" && email.x_priority)
                headers += `X-Priority: ${email.x_priority}\r\n`;

            else if (header === "references" && email.email_references)
                headers += `References: ${email.email_references}\r\n`;

            else if (header === "in-reply-to" && email.in_reply_to)
                headers += `In-Reply-To: ${email.in_reply_to}\r\n`;

            else if (header === "content-type") {
                const contentType = lowercaseHeaders['content-type'] || email.content_type;

                headers += `Content-Type: ${contentType}; charset=${email.charset ?? 'utf-8'}${contentType.startsWith("multipart") ? `; boundary="${email.boundary}"` : ""}\r\n`;
            }

            else if (header === "content-transfer-encoding")
                headers += `Content-Transfer-Encoding: ${this.getContentTransferEncoding(email)}\r\n`;

            else if (header === "reply-to" && email.reply_to)
                headers += `Reply-To: ${email.reply_to}\r\n`;

            else if (header === "received" && email.received)
                headers += `Received: ${email.received}\r\n`;

            else if (header === "x-received" && email.x_received)
                headers += `X-Received: ${email.x_received}\r\n`;
        }

        return headers + "\r\n";
    }

    parseMimeParts(body, boundary) {
        if (!boundary)
            return [];

        const delimiter = `--${boundary}`;
        const sections = body.split(delimiter);

        const parts = [];

        for (let section of sections.slice(1)) {
            section = section.replace(/^\r?\n/, "");

            if (section.startsWith("--"))
                break;

            section = section.replace(/\r?\n$/, "");

            if (!section.trim())
                continue;

            const separator = section.indexOf("\r\n\r\n");
            const separatorLength = 4;

            if (separator === -1)
                continue;

            const rawHeaders = section.slice(0, separator);
            const content = section.slice(separator + separatorLength);

            const headers = {};

            for (const line of rawHeaders.split(/\r\n/)) {
                const index = line.indexOf(":");

                if (index === -1)
                    continue;

                headers[line.slice(0, index).trim().toLowerCase()] = line.slice(index + 1).trim();
            }

            const contentType = headers["content-type"] ?? "text/plain";
            const childBoundary = contentType.match(/boundary="?([^";]+)"?/i)?.[1];

            parts.push({headers, content, contentType, boundary: childBoundary, parts: childBoundary ? this.parseMimeParts(content, childBoundary) : []});
        }

        return parts;
    }

    getMimeSection(parts, section) {
        const indexes = section.split(".").map(Number);

        let currentParts = parts;
        let current = null;

        for (const index of indexes) {
            if (index < 1 || index > currentParts.length)
                return null;

            current = currentParts[index - 1];
            currentParts = current.parts;
        }

        return current;
    }

    parseRawEmail(raw) {
        if (!raw)
            return { headers: {}, body: "" };

        const separator = raw.search(/\r?\n\r?\n/);

        if (separator === -1)
            return { headers: {}, body: raw };

        const separatorMatch = raw.slice(separator).match(/^\r?\n\r?\n/);
        const separatorLength = separatorMatch[0].length;

        const rawHeaders = raw.slice(0, separator);
        const body = raw.slice(separator + separatorLength);

        return { headers: this.parseMimeHeaders(rawHeaders), body };
    }

    parseMimeHeaders(rawHeaders) {
        const headers = {};
        const lines = rawHeaders.split(/\r?\n/);

        let currentHeader = null;

        for (const line of lines) {
            if (/^[ \t]/.test(line) && currentHeader) {
                headers[currentHeader] += ` ${line.trim()}`;

                continue;
            }

            const separator = line.indexOf(":");

            if (separator === -1)
                continue;

            const name = line.slice(0, separator).trim().toLowerCase();
            const value = line.slice(separator + 1).trim();

            if (!name)
                continue;

            if (Object.hasOwn(headers, name))
                headers[name] += `, ${value}`;
            else
                headers[name] = value;

            currentHeader = name;
        }

        return headers;
    }

    parseMimeParts(body, boundary) {
        if (!boundary)
            return [];

        const parts = [];
        const escapedBoundary = boundary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

        const delimiterRegex = new RegExp(`(?:^|\\r?\\n)--${escapedBoundary}(--)?[ \\t]*(?:\\r?\\n|$)`, "g");
        const delimiters = [];
        let match;

        while ((match = delimiterRegex.exec(body)) !== null) {
            delimiters.push({index: match.index, end: delimiterRegex.lastIndex, closing: Boolean(match[1]) });

            if (match[0].length === 0)
                delimiterRegex.lastIndex++;
        }

        for (let i = 0; i < delimiters.length; i++) {
            const delimiter = delimiters[i];

            if (delimiter.closing)
                break;

            const next = delimiters[i + 1];

            if (!next)
                break;

            let section = body.slice(delimiter.end, next.index);
            section = section.replace(/(?:\r?\n)$/, "");

            if (!section)
                continue;

            const separatorMatch = section.match(/\r?\n\r?\n/);

            if (!separatorMatch)
                continue;

            const separator = separatorMatch.index;
            const rawHeaders = section.slice(0, separator);
            const content = section.slice(separator + separatorMatch[0].length);

            const headers = this.parseMimeHeaders(rawHeaders);
            const contentType = headers["content-type"] || "text/plain";

            const childBoundary = this.getMimeParameter(contentType, "boundary");
            const partsForChild = childBoundary ? this.parseMimeParts(content, childBoundary) : [];

            parts.push({ headers, content, contentType, boundary: childBoundary, parts: partsForChild });
        }

        return parts;
    }

    getMimeParameter(value, parameter) {
        if (!value)
            return null;

        const escaped = parameter.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const regex = new RegExp(`(?:^|;)\\s*${escaped}\\s*=\\s*(?:"((?:\\\\.|[^"])*)"|([^;\\s]*))`, "i");
        const match = value.match(regex);

        if (!match)
            return null;

        return (match[1] ?? match[2] ?? "").replace(/\\(.)/g, "$1");
    }

    getMimeType(contentType) {
        const match = (contentType || "text/plain").match(/^\s*([^/;\s]+)\s*\/\s*([^;\s]+)/);

        if (!match)
            return ["text", "plain"];

        return [match[1].toLowerCase(), match[2].toLowerCase()];
    }

    getMimeParameters(contentType) {
        const parameters = [];
        const parameterRegex = /;\s*([^=;\s]+)\s*=\s*(?:"((?:\\.|[^"])*)"|([^;\s]*))/g;

        let match;

        while ((match = parameterRegex.exec(contentType || "")) !== null) {
            const name = match[1].toUpperCase();
            const value = (match[2] ?? match[3] ?? "").replace(/\\(.)/g, "$1");

            parameters.push(this.quoteIMAP(name), this.quoteIMAP(value));
        }

        return parameters.length ? `(${parameters.join(" ")})` : "NIL";
    }

    getMimeHeader(headers, name) {
        if (!headers)
            return null;

        const key = Object.keys(headers).find(key => key.toLowerCase() === name.toLowerCase());

        return key ? headers[key] : null;
    }

    getMimeDisposition(headers) {
        const disposition = this.getMimeHeader(headers, "content-disposition");

        if (!disposition)
            return "NIL";

        const separator = disposition.indexOf(";");
        const type = (separator === -1 ? disposition : disposition.slice(0, separator)).trim().toUpperCase();
        const parameters = separator === -1 ? "NIL" : this.getMimeParameters(disposition.slice(separator + 1));

        return `(${this.quoteIMAP(type)} ${parameters})`;
    }

    countMimeLines(content) {
        if (!content)
            return 0;

        const matches = content.match(/\r\n|\n|\r/g);
        return matches ? matches.length + (/(?:\r\n|\n|\r)$/.test(content) ? 0 : 1) : 1;
    }

    serializeSinglePartStructure(part) {
        const headers = part.headers || {};
        const content = part.content || "";
        const contentType = this.getMimeHeader(headers, "content-type") || part.contentType || "text/plain";

        const [type, subtype] = this.getMimeType(contentType);
        const parameters = this.getMimeParameters(contentType);
        const contentId = this.getMimeHeader(headers, "content-id");

        const description = this.getMimeHeader(headers, "content-description");
        const encoding = this.getMimeHeader(headers, "content-transfer-encoding") || "7bit";
        const octets = Buffer.byteLength(content, "utf8");

        const id = contentId ? this.quoteIMAP(contentId.replace(/^<|>$/g, "")) : "NIL";
        const desc = description ? this.quoteIMAP(description) : "NIL";

        const encoded = this.quoteIMAP(encoding.toUpperCase());
        const fields = [this.quoteIMAP(type), this.quoteIMAP(subtype), parameters, id, desc, encoded, octets];

        if (type === "text")
            fields.push(this.countMimeLines(content));

        const md5 = this.getMimeHeader(headers, "content-md5");
        fields.push(md5 ? this.quoteIMAP(md5) : "NIL");

        fields.push(this.getMimeDisposition(headers));
        const language = this.getMimeHeader(headers, "content-language");

        if (language) {
            const languages = language.split(",").map(value => value.trim());

            fields.push(languages.length === 1 ? this.quoteIMAP(languages[0]) : `(${languages.map(value => this.quoteIMAP(value)).join(" ")})`);
        } else
            fields.push("NIL");

        const location = this.getMimeHeader(headers, "content-location");
        fields.push(location ? this.quoteIMAP(location) : "NIL");

        return `(${fields.join(" ")})`;
    }

    serializeMultipartStructure(parts, contentType, headers = {}) {
        const serializedParts = parts.map(part => {
            const partType = this.getMimeHeader(part.headers, "content-type") || part.contentType || "text/plain";
            const [type] = this.getMimeType(partType);

            if (type === "multipart")
                return this.serializeMultipartStructure(part.parts || [], partType, part.headers);

            return this.serializeSinglePartStructure(part);
        });

        const [, subtype] = this.getMimeType(contentType);
        const parameters = this.getMimeParameters(contentType);

        const fields = [...serializedParts, this.quoteIMAP(subtype), parameters, this.getMimeDisposition(headers)];
        const language = this.getMimeHeader(headers, "content-language");

        if (language) {
            const languages = language.split(",").map(value => value.trim());

            fields.push(languages.length === 1 ? this.quoteIMAP(languages[0]) : `(${languages.map(value => this.quoteIMAP(value)).join(" ")})`);
        } else
            fields.push("NIL");

        const location = this.getMimeHeader(headers, "content-location");
        fields.push(location ? this.quoteIMAP(location) : "NIL");

        return `(${fields.join(" ")})`;
    }

    createBodyStructure(raw) {
        const { headers, body } = this.parseRawEmail(raw);
        const contentType = headers["content-type"] || "text/plain";

        const [type] = this.getMimeType(contentType);

        if (type === "multipart") {
            const boundary = this.getMimeParameter(contentType, "boundary");
            const parts = this.parseMimeParts(body, boundary);

            return this.serializeMultipartStructure(parts, contentType, headers);
        }

        return this.serializeSinglePartStructure({ headers, content: body, contentType, parts: [] });
    }
}