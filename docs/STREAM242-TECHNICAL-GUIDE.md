# STREAM242 — Guide technique et reprise du projet

Dernière mise à jour : 26 décembre 2026

## 1. Architecture

- Dépôt GitHub : `roscaofficiel-alt/Stream242`
- Branche de production connue : `main`
- Worker Cloudflare : `stream242`
- Fichiers statiques : dossier `public/`
- Base D1 : `stream242-db`
- Binding D1 dans le Worker : `DB`
- Binding des assets : `ASSETS`

Le code source est dans GitHub. Le Worker et la base D1 sont hébergés chez Cloudflare. Le mot de passe de connexion à l'administration du site ne remplace pas les accès GitHub et Cloudflare.

## 2. Fichiers principaux

- `worker.js` : API, authentification, commandes, paiements, abonnements, stock et administration.
- `public/index.html` : boutique publique et panier.
- `public/admin.html` : interface d'administration.
- `public/client.html` : espace personnel client.
- `docs/STREAM242-TECHNICAL-GUIDE.md` : documentation de reprise.

## 3. Espace client — branche de travail

La branche `client-portal-2026` contient le premier lot du nouvel espace client. Elle n'est pas la branche de production.

Fonctions ajoutées dans ce lot :
- Création de compte avec prénom, nom, numéro WhatsApp et PIN à 6 chiffres.
- Connexion par numéro WhatsApp et PIN.
- Hash du PIN avec PBKDF2-SHA-256, sel individuel et 100 000 itérations (valeur réellement utilisée par le code).
- Blocage temporaire après cinq échecs de connexion.
- Cookie de session HTTP-only, Secure, SameSite=Lax, durée de 30 jours.
- Changement du PIN avec vérification de l'ancien PIN.
- Consultation du profil ; les corrections du prénom, du nom et du numéro WhatsApp passent par l'assistance après vérification. Le changement de PIN est disponible depuis l'espace client.
- Consultation des commandes du compte connecté et des abonnements liés.
- Renouvellement d’un abonnement depuis l’historique, avec création d’une nouvelle commande et message WhatsApp prérempli.
- Alerte dans l’espace client lorsqu’un abonnement arrive à expiration dans les trois jours.
- Statistiques d’audience anonymisées, inscriptions cumulées et indicateurs commerciaux.
- Historique conservé, y compris les abonnements expirés.
- Commandes rattachées au compte connecté ; les coordonnées ne sont plus envoyées par le formulaire de commande.
- Mode test activable par le propriétaire depuis la fiche client dans l'administration.
- Les comptes de test sont exclus des statistiques d'inscriptions lorsqu'ils sont marqués comme tests ; leurs commandes et paiements sont exclus des totaux commerciaux et ne réservent aucun profil réel du stock.
- Les renouvellements sont identifiés séparément et comptabilisés dans les statistiques de fidélisation.

### Limitation de liaison des anciens dossiers clients

Pour éviter qu'une personne puisse revendiquer l'historique d'un autre client en connaissant simplement son numéro, l'inscription bloque actuellement un numéro WhatsApp déjà présent dans les anciennes fiches clients. Ces comptes devront être liés après vérification manuelle. Ne pas supprimer les anciennes fiches pour contourner cette protection.

## 4. API client ajoutées

- `POST /api/client/register`
- `POST /api/client/login`
- `GET /api/client/session`
- `POST /api/client/logout`
- `PUT /api/client/profile` : route volontairement refusée (403) tant que le parcours de vérification d'identité pour les corrections de profil n'est pas mis en place.
- `POST /api/client/change-pin`
- `GET /api/client/orders`
- `POST /api/client/renew`
- `POST /api/analytics/visit`
- `GET /api/admin/analytics`
- `POST /api/admin/customers/test-mode` (propriétaire uniquement)

Les API client filtrent les commandes par l'identifiant du compte issu de la session signée. Ne jamais accepter un customer_id envoyé par le navigateur pour déterminer les données accessibles.

## 5. Test client sans paiement réel

1. Déployer d'abord la branche de travail sur un environnement de prévisualisation, pas directement en production.
2. Créer un compte client avec un numéro de test réellement accessible.
3. Dans l'administration, ouvrir la rubrique Clients et activer « Mode test » sur ce compte.
4. Le client passe une commande comme un client normal.
5. L'administrateur confirme manuellement la commande et active l'abonnement.
6. Vérifier que le client voit le changement de statut et les dates.
7. Vérifier que les commandes de test sont identifiées et exclues des montants commerciaux.

Activer le mode test avant la création de la commande : le marqueur est copié sur chaque nouvelle commande et ne change pas rétroactivement les anciennes commandes.

## 6. Sécurité et données

- Ne jamais stocker un PIN en clair.
- Ne jamais afficher le PIN du client dans l'administration.
- Ne pas partager les identifiants privés des comptes de streaming dans les données publiques.
- Ne pas supprimer de données réelles pendant les tests.
- Sauvegarder D1 avant toute migration risquée.
- Vérifier les permissions des routes administrateur après chaque modification.
- Les changements de numéro WhatsApp sont volontairement bloqués dans le profil tant qu'un parcours de vérification n'est pas conçu.
- La récupération d'un PIN oublié doit être conçue avec une vérification de propriété ; ne pas réinitialiser un PIN sur simple demande non vérifiée.

## 7. Développement futur

Avant chaque évolution :
1. Lire les fichiers actuels depuis GitHub.
2. Créer une branche de travail.
3. Sauvegarder D1 si le changement touche au schéma ou aux données.
4. Faire des migrations additives et non destructives.
5. Tester les routes et les parcours avant fusion.
6. Préserver le design noir/rouge validé.
7. Ne déployer en production qu'après validation du propriétaire.

## 8. Intégration future des paiements Mobile Money

Pour ajouter MTN Mobile Money, Airtel Money ou Orange Money :
1. Ouvrir un compte marchand auprès du prestataire et vérifier les frais, pays et API disponibles.
2. Ajouter les identifiants API uniquement dans les secrets Cloudflare du Worker ; jamais dans GitHub, le HTML ou la base de données.
3. Faire créer la transaction par le Worker après confirmation du panier.
4. Vérifier côté serveur la signature et le statut réel de la notification du prestataire ; ne jamais faire confiance à une simple page de retour navigateur.
5. Traiter chaque référence de transaction une seule fois pour éviter les doubles confirmations.
6. Confirmer la commande et autoriser l'activation/stock uniquement après une confirmation vérifiée.
7. Conserver le parcours de validation manuelle comme solution de secours.

Le numéro WhatsApp Business doit rester lu depuis le paramètre central `whatsapp_business` ; aucun numéro différent ne doit être codé en dur dans les pages.

## 9. Confidentialité du dépôt

Le dépôt GitHub est actuellement public. Après validation complète de l'application, passer le dépôt en privé dans les paramètres GitHub. Ce changement de visibilité ne supprime pas le code et ne change pas à lui seul le fonctionnement du Worker Cloudflare. Vérifier toutefois que les éventuelles intégrations de déploiement conservent leurs autorisations après le changement.


## 10. Préparation de la mise en production

La prévisualisation et la production sont deux environnements séparés.

Avant toute mise en ligne de la nouvelle version :

1. Vérifier que le code validé est bien présent dans la branche destinée à la production.
2. Créer et contrôler une sauvegarde de la base D1 `stream242-db`.
3. Dans les paramètres **Production** du Worker Cloudflare, vérifier les trois variables nécessaires à l'administration : `ADMIN_USERNAME`, `ADMIN_PASSWORD` et `ADMIN_SESSION_SECRET`.
4. Renseigner en production le même identifiant et le même mot de passe définitifs que ceux validés dans la prévisualisation. Les valeurs secrètes ne doivent jamais être copiées dans GitHub ni envoyées dans une conversation.
5. Conserver une valeur forte et privée pour `ADMIN_SESSION_SECRET`. Ne pas la remplacer par le mot de passe administrateur.
6. Vérifier que le binding `DB` de production pointe toujours vers `stream242-db`, et que le binding de prévisualisation pointe vers `stream242-preview-db`.
7. Vérifier les parcours essentiels après déploiement : connexion administrateur, connexion client, création de commande et consultation côté administration.

Les secrets configurés dans « Base des aperçus » ne sont pas automatiquement répercutés dans l'environnement Production. Toute modification de Production et tout déploiement final nécessitent l'accord explicite du propriétaire.

Ne jamais lancer une migration ou un test destructif sur `stream242-db`. Les créations et évolutions de tables effectuées par l'application doivent rester additives ; une sauvegarde doit être vérifiée avant le lancement.
