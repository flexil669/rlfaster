
<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>RLFaster | Rocket League</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#080e1d;color:#fff;font-family:Arial,sans-serif}
header{padding:22px 6%;background:#101a30;border-bottom:1px solid #263653;display:flex;justify-content:space-between;align-items:center}
.logo{font-size:27px;font-weight:bold;color:#39baff}
.logo span{color:#ff922e}
button{background:#159ce9;color:white;border:0;padding:12px 18px;border-radius:8px;cursor:pointer;font-weight:bold}
nav{display:flex;gap:10px;padding:18px 6%;flex-wrap:wrap;background:#0d1528}
nav button{background:#182642}
nav button.active{background:#168bd1}
main{padding:30px 6%;max-width:1250px;margin:auto}
h1{font-size:34px}
h2{color:#43baff}
p{color:#aebbd0;line-height:1.6}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:18px}
.card{background:#111d33;border:1px solid #263b5c;border-radius:14px;padding:22px}
.stat{font-size:30px;font-weight:bold;color:#ff9b37;margin-top:12px}
.page{display:none}
.page.active{display:block}
input{padding:12px;border-radius:8px;border:1px solid #345;background:#101a30;color:white;margin:5px;width:min(100%,300px)}
footer{text-align:center;padding:35px;color:#7788a4}
@media(max-width:600px){header{padding:18px;flex-wrap:wrap;gap:12px}nav{display:grid;grid-template-columns:repeat(2,1fr)}nav button{width:100%}main{padding:22px 16px}h1{font-size:27px}}
</style>
</head>
<body>
<header>
<div class="logo">RL<span>Faster</span></div>
<button onclick="alert('La connexion Epic sera activée après la configuration du serveur.')">Connexion Epic Games</button>
</header>
<nav>
<button class="active" onclick="showPage('home',this)">Accueil</button>
<button onclick="showPage('profile',this)">Mon profil</button>
<button onclick="showPage('pros',this)">Joueurs pros</button>
<button onclick="showPage('compare',this)">Comparateur</button>
<button onclick="showPage('ranking',this)">Classements</button>
</nav>
<main>
<section id="home" class="page active">
<h1>Bienvenue sur RLFaster ⚡</h1>
<p>Ton espace communautaire Rocket League. Analyse, compare et progresse.</p>
<div class="grid">
<div class="card"><h2>Mon rang</h2><div class="stat">Non connecté</div><p>Connecte ton compte pour afficher tes données.</p></div>
<div class="card"><h2>Victoires</h2><div class="stat">—</div><p>Statistiques de matchs</p></div>
<div class="card"><h2>Buts</h2><div class="stat">—</div><p>Statistiques de matchs</p></div>
<div class="card"><h2>Meilleur mode</h2><div class="stat">—</div><p>À découvrir</p></div>
</div>
</section>
<section id="profile" class="page">
<h1>Mon profil</h1><div class="card"><h2>Profil Rocket League</h2><p>Connecte-toi avec Epic Games pour associer ton profil.</p><button onclick="alert('La connexion Epic sera configurée côté serveur.')">Se connecter avec Epic Games</button></div>
</section>
<section id="pros" class="page">
<h1>Joueurs professionnels</h1><p>Quelques joueurs à suivre dans la scène compétitive.</p>
<div class="grid">
<div class="card"><h2>Zen</h2><p>Joueur professionnel français</p></div>
<div class="card"><h2>Vatira</h2><p>Joueur professionnel français</p></div>
<div class="card"><h2>ApparentlyJack</h2><p>Joueur professionnel international</p></div>
</div>
</section>
<section id="compare" class="page">
<h1>Comparateur</h1><div class="card"><p>Compare les statistiques de deux joueurs.</p><input id="p1" placeholder="Joueur 1"><input id="p2" placeholder="Joueur 2"><button onclick="comparePlayers()">Comparer</button><p id="result"></p></div>
</section>
<section id="ranking" class="page">
<h1>Classements</h1><div class="card"><p>Les classements seront alimentés lorsque les données des joueurs seront disponibles.</p></div>
</section>
</main>
<footer>RLFaster · Communauté Rocket League</footer>
<script>
function showPage(id,btn){
document.querySelectorAll('.page').forEach(p=>p.classList.remove('active'));
document.getElementById(id).classList.add('active');
document.querySelectorAll('nav button').forEach(b=>b.classList.remove('active'));
btn.classList.add('active');
}
function comparePlayers(){
let a=document.getElementById('p1').value;
let b=document.getElementById('p2').value;
document.getElementById('result').textContent=a&&b?'Comparaison demandée : '+a+' / '+b:'Entre deux noms de joueurs.';
}
</script>
</body>
</html>
