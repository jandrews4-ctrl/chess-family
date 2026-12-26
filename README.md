# Family Chess

A browser-based chess app for the family. Install it to the home screen on Android or iPhone. Sign in with Google, play games, and keep a running scoreboard of wins, losses and draws.

**Rules in this version**
- Each game starts with the first player as white. The second player joins with an invite link or code.
- If the player whose turn it is does not move for **7 days**, they lose. A scheduled job checks every hour.
- Resign at any time.
- Clocks, move timers under 7 days, and more time controls come in later steps.

**Stack:** static HTML/JavaScript on GitHub Pages, Supabase for login, database and live updates, chess.js for the rules.

---

## One-time setup

### 1. GitHub
1. Create a **public** repository named `chess-family`. (GitHub Pages is free for public repos on a personal account.)
2. Push these files to the `main` branch.
3. In the repo, go to **Settings > Pages**, and under **Build and deployment** set **Source** to **GitHub Actions**.

### 2. Supabase
1. Go to supabase.com, create a free account, and create a new project. Pick the region closest to you.
2. Open **SQL Editor > New query**, paste the entire contents of `supabase/schema.sql`, and click **Run**. It should finish with "Success".
3. Go to **Project Settings > API** and copy:
   - the **Project URL**
   - the **anon public** key

### 3. Google sign-in
1. In Google Cloud Console (console.cloud.google.com), create a project and open **APIs & Services > OAuth consent screen**.
   - User type: **External**. App name: Family Chess. Add your email as the support and developer contact.
   - While the app is in **Testing** mode, each family member's Google address must be added under **Test users**. Add everyone, or click **Publish app** once you are happy.
2. Go to **APIs & Services > Credentials > Create credentials > OAuth client ID**.
   - Application type: **Web application**.
   - Under **Authorized redirect URIs**, add the callback shown on the Supabase page at **Authentication > Providers > Google**. It looks like `https://YOUR-PROJECT-REF.supabase.co/auth/v1/callback`.
3. Copy the **Client ID** and **Client secret** into Supabase at **Authentication > Providers > Google**, turn it on, and save.

### 4. Supabase URL settings
In Supabase go to **Authentication > URL Configuration**:
- **Site URL:** `https://YOUR-GITHUB-USERNAME.github.io/chess-family/`
- **Redirect URLs:** add the same address.

### 5. Connect the app
Edit `config.js` and paste your Project URL and anon key. The anon key is meant to be public. Security comes from the row-level rules in the schema. Commit the change. The GitHub Action deploys the site in about a minute.

Open `https://YOUR-GITHUB-USERNAME.github.io/chess-family/` on each phone.

### 6. Install on the phones
- **Pixel (Chrome):** menu (three dots) > **Install app** or **Add to Home screen**.
- **iPhone (Safari):** Share button > **Add to Home Screen**. Open it from the home screen icon.

---

## How to play
1. Tap **New game**. Share the invite link (or the 6-character code) with your family member.
2. They sign in and open the link. They become black and the game starts.
3. Tap a piece, then tap a highlighted square to move.
4. Wins, losses and draws show up in the scoreboard and the game log.

## Known limits for now
- Moves are checked by the app before they are sent. Next step: check them on the server so nobody can cheat by editing the app.
- Pawn promotion always becomes a queen.
- No clocks yet.
