import { Command } from "./command.js";
import STATES from '../imapStates.js';

export class StoreCommand extends Command {
    command = async (tag, args, options) => {
        if (this.connection.state == STATES.NOT_AUTHENTICATED)
            return this.connection.send(`${tag} NO Please Authenticate First`);

        if (this.connection.state != STATES.SELECTED)
            return this.connection.send(`${tag} NO Please Select a mailbox first`);

        const uid = options.uid ?? false;
        const sequence = args[0];
        const action = args[1];
        const flags = [...new Set(args[2].map(flag => this.capitalizeFlag(flag)))];

        const mailboxEmails = await this.database.getMailboxEmailsNoContent(this.connection.user.email, this.connection.mailbox.uid);
        const selectedMails = this.selectEmails(mailboxEmails, sequence, uid);
        const sequenceNumbers = new Map(mailboxEmails.map((email, index) => [email, index + 1]));

        const actionUpper = action.toUpperCase();
        const add = actionUpper.startsWith("+FLAGS");
        const remove = actionUpper.startsWith("-FLAGS");
        const silent = actionUpper.endsWith(".SILENT");

        for (let email of selectedMails) {
            const emailFlags = new Set(email.flags.map(flag => this.capitalizeFlag(flag)));

            for (let flag of flags) {
                if (add && !emailFlags.has(flag)) {
                    emailFlags.add(flag);

                    await this.database.addFlag(email.mail_id, this.connection.user.email, flag);
                } else if (remove && emailFlags.has(flag)) {
                    emailFlags.delete(flag);

                    await this.database.removeFlag(email.mail_id, this.connection.user.email, flag);
                }
            }

            if (!silent) {
                const new_flags = await this.database.getEmailFlagsFromMailbox(email.mail_id, this.connection.user.email, this.connection.mailbox.uid);
                const email_sequence = sequenceNumbers.get(email);

                this.connection.send(`* ${email_sequence} FETCH (FLAGS (${new_flags.join(' ')}))`);
            }
        }

        this.connection.send(`${tag} OK STORE completed`);
    };
}