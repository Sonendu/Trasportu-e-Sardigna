# Email di Supabase Auth (modelli in `supabase/templates/`)

I modelli sono in italiano, con il logo del sito (`/images/mascot-256.png`), e si leggono anche nei client di posta senza CSS (tabelle e stili in linea).

## Prima di tutto: URL del sito

Dashboard Supabase → Authentication → **URL Configuration**:

- **Site URL**: `https://trasportuesardigna.it`
- **Redirect URLs**: `https://trasportuesardigna.it/**` e `https://www.trasportuesardigna.it/**`

I link delle mail sono `{{ .SiteURL }}/?token_hash=…&type=…`: se Site URL punta altrove (per esempio `localhost:3000`, il valore iniziale), i link non funzionano. Il sito verifica il codice da sé (`consumeAuthRedirect` in `app/src/api.js`), quindi un antivirus della posta che apre i link in anticipo non li consuma.

## Dove incollarli

Dashboard → Authentication → **Emails** → **Templates**. Per ognuno: oggetto (sotto) e il contenuto del file HTML.

| Modello in Supabase | File | Oggetto |
|---|---|---|
| Confirm sign up | `confirmation.html` | Conferma il tuo account Trasportu e Sardigna |
| Invite user | `invite.html` | Sei stato invitato su Trasportu e Sardigna |
| Magic link | `magic_link.html` | Il tuo link di accesso a Trasportu e Sardigna |
| Change email address | `email_change.html` | Conferma il nuovo indirizzo email |
| Reset password | `recovery.html` | Scegli una nuova password per Trasportu e Sardigna |
| Reauthentication | `reauthentication.html` | Il tuo codice di verifica |
| Password changed (notifica di sicurezza) | `password_changed_notification.html` | La tua password è stata cambiata |
| Email address changed (notifica di sicurezza) | `email_changed_notification.html` | Il tuo indirizzo email è stato cambiato |

Le due notifiche di sicurezza partono solo se le attivi nella stessa pagina.

## Perché non sono in `config.toml`

Si potrebbero dichiarare in `supabase/config.toml` (`[auth.email.template.recovery]`, `content_path = "./templates/recovery.html"`, ecc.) e pubblicare con `supabase config push`. **Non farlo senza aver copiato prima in `config.toml` tutta la sezione `[auth]` del progetto remoto**: `config push` invia l’intera configurazione Auth e i valori predefiniti locali (per esempio `enable_confirmations = false`) sovrascriverebbero quelli di produzione.

## Mittente

Con il server di posta integrato di Supabase si possono mandare poche email all’ora: per un servizio pubblico conviene configurare un SMTP proprio (Authentication → Emails → SMTP Settings), con mittente per esempio `noreply@trasportuesardigna.it`.
