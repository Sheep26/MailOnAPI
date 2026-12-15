import { Command } from "./command.js";
import STATES from '../imapStates.js';

export class SelectCommand extends Command {
    command = async (tag, args) => {
        if (this.connection.state == STATES.NOT_AUTHENTICATED)
            return this.connection.send(`${tag} NO Please Authenticate First`);

        if (!args[0])
            return this.connection.send(`${tag} BAD SELECT requires mailbox`);

        const mailbox = await this.database.getMailBox(this.connection.user.email, args[0]);

        if (!mailbox)
            return this.connection.send(`${tag} NO Mailbox does not exist`);

        const emails = await this.database.getMailboxEmailsNoContent(this.connection.user.email, mailbox.uid);
        const recent = emails.filter(email => email.recent);
        const unreadIndex = emails.findIndex(email => !this.hasFlag(email, "\\Seen"));

        this.connection.mailbox = mailbox;
        this.connection.state = STATES.SELECTED;
        this.connection.readonly = false;

        this.connection.send(`* ${emails.length} EXISTS`);
        this.connection.send(`* ${recent.length} RECENT`);

        if (unreadIndex !== -1)
            this.connection.send(`* OK [UNSEEN ${unreadIndex + 1}] Message ${unreadIndex + 1} is first unseen`);

        this.connection.send(`* OK [UIDVALIDITY ${mailbox.uid}] UIDs valid`);
        this.connection.send(`* OK [UIDNEXT ${mailbox.uid_next}] Predicted next UID`);

        this.connection.send(`* FLAGS (${mailbox.flags})`);
        this.connection.send(`* OK [PERMANENTFLAGS (${mailbox.flags})] Permanent flags`);
        this.connection.send(`${tag} OK [READ-WRITE] SELECT completed`);

        recent.forEach(async email => {
            await this.database.markNotRecent(this.connection.user.email, email.mail_id);
        });
    };
}