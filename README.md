# Kiosque

Un site pour installer vos IPA sur iPhone avec **votre** certificat, et un panel pour changer ce certificat quand il expire ou qu’Apple le révoque. Tout fonctionne avec GitHub, sans serveur.

- `https://PSEUDO.github.io/DEPOT/` : la page publique, avec le bouton « Installer » (et un code QR sur ordinateur)
- `https://PSEUDO.github.io/DEPOT/admin.html` : le panel

## Mise en route

1. Le dépôt doit être **public** (GitHub Pages n’est pas offert aux dépôts privés avec un compte gratuit).
2. Dans le dépôt : **Settings › Pages › Build and deployment › Source**, choisissez **GitHub Actions**.
3. Onglet **Actions › Publier le site › Run workflow**. La première publication prend moins d’une minute.
4. Ouvrez le panel et suivez les trois étapes affichées pour créer votre jeton d’accès GitHub.
5. Ajoutez le certificat (`.p12`, mot de passe, `.mobileprovision`), puis l’IPA.

Il faut un profil Ad Hoc, Développement ou Entreprise. Les profils App Store ne permettent pas l’installation directe.

## Changer de certificat

Dans le panel : **Changer de certificat**, choisissez les deux nouveaux fichiers, puis **Vérifier et activer**. Toutes les apps sont re-signées et les liens ne changent pas. Gardez vos fichiers : GitHub ne permet pas de relire un certificat enregistré, donc pas de retour en arrière sans eux.

Chaque jour, le site demande à Apple si le certificat est révoqué. Si c’est le cas, ou s’il est expiré, les boutons « Installer » sont désactivés jusqu’au remplacement. GitHub met ce contrôle en pause après 60 jours sans activité dans le dépôt ; ouvrir le panel le relance.

Les iPhone qui ont déjà l’app doivent la réinstaller depuis le site. Si le nouveau certificat vient d’une **autre équipe**, il faut d’abord supprimer l’ancienne version, et ses données sont perdues.

## Ce qui est public, ce qui ne l’est pas

| Élément | Où | Visible par tous |
| --- | --- | --- |
| Clé privée du certificat | Secret GitHub chiffré `CERTIFICAT` | Non |
| Mot de passe du .p12 | Nulle part : il sert dans votre navigateur puis est oublié | Non |
| Jeton GitHub | Votre navigateur | Non |
| IPA d’origine | Branche `donnees` | **Oui** |
| IPA signée | GitHub Pages | **Oui** |
| Profil : nom d’équipe, UDID des iPhone | Dans l’IPA signée, comme dans toute app Ad Hoc | **Oui** |

Toute personne ayant accès en écriture au dépôt peut utiliser le certificat : n’ajoutez que des collaborateurs de confiance. Ne publiez que des apps que vous avez le droit de distribuer.

## Limites de GitHub

- 1 Go pour l’ensemble des IPA signées
- environ 100 Go de téléchargements par mois
- le jeton du panel expire au bout d’un an au plus ; il suffit d’en créer un nouveau

## Si l’installation échoue

| Ce que vous voyez | Cause probable |
| --- | --- |
| « Impossible d’installer l’app » | L’UDID de l’iPhone n’est pas dans le profil. Les profils Entreprise n’ont pas cette limite. |
| Même message, UDID présent | Le profil ne couvre pas l’identifiant de l’app (le panel le signale), ou une extension pose problème : essayez « Retirer les extensions » dans « Modifier ». |
| « Développeur non approuvé » | Réglages › Général › VPN et gestion de l’appareil › Faire confiance. |
| L’app se ferme aussitôt ouverte | L’IPA vient de l’App Store et reste chiffrée par Apple : elle ne peut pas être re-signée. |
| Rien ne se passe au toucher | La page est ouverte dans Instagram, Telegram… Ouvrez-la dans Safari. |

## Comment ça marche

Le panel est une page fixe qui parle directement à l’API de GitHub depuis votre navigateur. Il vérifie le certificat, le chiffre et le range dans les secrets du dépôt, enregistre les IPA dans la branche `donnees`, puis lance `.github/workflows/publier.yml`. Ce workflow signe les IPA avec [zsign](https://github.com/zhlynn/zsign) et publie le site.

```
site/       pages publiées (site/vendor : bibliothèques regroupées par « npm run vendor »)
scripts/    signature et contrôle quotidien, sans dépendance
test/       npm install && npm test (demande zsign, openssl, unzip, python3 et Playwright)
```

Bibliothèques : zsign, tweetnacl, blakejs, node-forge, qrcode-generator. Police : Familjen Grotesk (OFL).
