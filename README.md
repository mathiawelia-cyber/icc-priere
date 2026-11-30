# Chaîne de prière · ICC Beauvais

Application web (PWA) qui permet de réserver un créneau de prière de 30 min,
du lundi au vendredi soir, de 22h à 1h. Un créneau réservé n'est plus disponible pour les autres.
Des rappels sont envoyés en notification **1h, 30 min et 5 min** avant le créneau.

## Structure
- `public/` : le site à héberger (HTML/CSS/JS statique, service worker, manifest, logo)
- `supabase/functions/send-reminders/` : fonction qui envoie les notifications push
- Base de données : projet Supabase `icc-priere` (ref `ryxvdqlneuzxryzxvgfj`, région Paris)
  - `bookings` : les réservations (un seul nom par soir + créneau, contrainte unique)
  - `push_subs` : abonnements aux notifications (privés)
  - `app_config` : clés VAPID (privées)
  - Tâche `pg_cron` `send-prayer-reminders` : appelle la fonction chaque minute

## Lancer en local
```bash
npx serve public
```

## Mettre en ligne
Site : **https://mathiawelia-cyber.github.io/icc-priere/** (GitHub Pages, branche `gh-pages` = contenu de `public/`).

Après une modification :
```bash
git add -A && git commit -m "…" && git push && git subtree push --prefix public origin gh-pages
```
(L'ancien site Netlify icc-priere-beauvais.netlify.app n'est plus mis à jour.)

## Rappels sur téléphone
- **Android (Chrome)** : accepter les notifications lors de la réservation.
- **iPhone (iOS 16.4+)** : ouvrir le site dans Safari → Partager → « Sur l'écran d'accueil »,
  puis ouvrir l'app depuis l'icône et réserver (Apple n'autorise le push qu'aux apps installées).

## Administration
- **Espace responsable** : `/admin.html` (bouton « Espace responsable » à droite du titre).
  Protégé par un code (stocké chiffré dans `app_config.admin_code_hash`, 10 essais ratés max / 15 min).
  Liste par soir de tous les créneaux avec le nom, la date de réservation, les rappels activés ;
  recherche par nom, onglet « Passés », export CSV (Excel), impression, suppression d'une réservation.
- Changer le code (SQL Editor Supabase) :
  `update app_config set value = extensions.crypt('NOUVEAU-CODE', extensions.gen_salt('bf', 10)) where key = 'admin_code_hash';`
  (le code est saisi en majuscules, écris donc NOUVEAU-CODE en majuscules)
- Accès brut : tableau de bord Supabase → Table editor → `bookings`.
