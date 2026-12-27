(() => {
  const socket = io();
  const $ = id => document.getElementById(id);
  const canvas = $("gameCanvas"), ctx = canvas.getContext("2d");
  const home = $("home"), gameScreen = $("gameScreen");
  let myId = null, roomCode = null, latest = null, dangerIds = [];
  let lastShoot = 0, toastTimer = null, explosions = [];
  const W = 900, H = 700, X0 = 90, Y0 = 110, DX = 120, DY = 120;
  const dirs = { up: [0,-1], down: [0,1], left: [-1,0], right: [1,0] };
  const opposite = { up:"down", down:"up", left:"right", right:"left" };
  const angle = { right:0, down:Math.PI/2, left:Math.PI, up:-Math.PI/2 };
  const fitCanvas = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = W * dpr; canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  fitCanvas(); window.addEventListener("resize", fitCanvas);
  function message(text, error = false) {
    $("homeMessage").textContent = text;
    $("homeMessage").style.color = error ? "#ff9a9f" : "#ffd34e";
  }
  function showGame(code) {
    roomCode = code; $("hudCode").textContent = code;
    home.classList.add("hidden"); gameScreen.classList.remove("hidden");
    $("endPanel").classList.add("hidden");
  }
  function playerName() { return $("playerName").value.trim().slice(0,14) || "Pilote"; }
  $("createBtn").addEventListener("click", () => {
    message(""); socket.emit("createRoom", { name: playerName() });
  });
  $("joinBtn").addEventListener("click", () => {
    const code = $("roomCode").value.toUpperCase().replace(/[^A-Z]/g, "").slice(0,4);
    if (code.length !== 4) return message("Entre un code de 4 lettres.", true);
    message(""); socket.emit("joinRoom", { code, name: playerName() });
  });
  $("roomCode").addEventListener("input", e => e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g,"").slice(0,4));
  socket.on("joined", data => { myId = data.playerId; showGame(data.code); });
  socket.on("joinError", text => message(text, true));
  socket.on("lobbyUpdate", data => {
    if (roomCode && data.code === roomCode) {
      $("lobbyNotice").classList.toggle("hidden", data.phase !== "lobby");
      $("lobbyNotice").textContent = `Salle ${data.code} — ${data.count}/4 pilotes • départ automatique`;
    }
  });
  socket.on("roundStarted", () => { $("lobbyNotice").classList.add("hidden"); $("endPanel").classList.add("hidden"); });
  socket.on("state", state => {
    latest = state;
    $("timer").textContent = Math.ceil(state.timeLeft);
    const alive = state.players.filter(p => p.alive).length;
    $("remaining").textContent = `${alive} / 4`;
    const me = state.players.find(p => p.id === myId);
    $("spectator").classList.toggle("hidden", !me || me.alive);
    if (state.phase === "lobby") $("lobbyNotice").classList.remove("hidden");
    if (state.phase === "finished") showEnd(state);
  });
  socket.on("danger", ids => { dangerIds = ids; });
  socket.on("elimination", data => {
    explosions.push({ x:data.x, y:data.y, born:performance.now() });
    if (data.id === myId) toast("Ta cible arrière a été touchée !");
    else if (data.by === myId) toast("Élimination !");
  });
  function toast(text) {
    $("toast").textContent = text; $("toast").classList.add("show");
    clearTimeout(toastTimer); toastTimer = setTimeout(() => $("toast").classList.remove("show"), 1300);
  }
  function showEnd(state) {
    $("endPanel").classList.remove("hidden");
    const winners = state.players.filter(p => state.winnerIds.includes(p.id));
    const won = winners.some(p => p.id === myId);
    $("endTitle").textContent = won ? "VICTOIRE !" : "Fin de partie";
    $("endText").textContent = winners.length ? `Survivant(s) : ${winners.map(p => p.name).join(", ")}` : "Personne n'a survécu.";
  }
  $("replayBtn").addEventListener("click", () => socket.emit("replay"));
  $("homeBtn").addEventListener("click", () => {
    socket.disconnect(); socket.connect();
    myId = null; roomCode = null; latest = null;
    gameScreen.classList.add("hidden"); home.classList.remove("hidden");
    $("endPanel").classList.add("hidden");
  });
  function sendDirection(dir) { if (latest?.phase === "playing") socket.emit("input", { direction:dir }); }
  document.querySelectorAll(".dir").forEach(btn => {
    const dir = btn.dataset.dir;
    btn.addEventListener("pointerdown", e => { e.preventDefault(); sendDirection(dir); });
  });
  let swipeStart = null;
  canvas.addEventListener("pointerdown", e => { swipeStart = { x:e.clientX, y:e.clientY }; });
  canvas.addEventListener("pointerup", e => {
    if (!swipeStart) return;
    const dx = e.clientX - swipeStart.x, dy = e.clientY - swipeStart.y;
    if (Math.hypot(dx,dy) > 24) sendDirection(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right":"left") : (dy > 0 ? "down":"up"));
    swipeStart = null;
  });
  function shoot() {
    const now = performance.now();
    if (now - lastShoot < 500) return;
    lastShoot = now; socket.emit("shoot");
    $("shootBtn").classList.add("cooldown");
    setTimeout(() => $("shootBtn").classList.remove("cooldown"), 500);
  }
  $("shootBtn").addEventListener("pointerdown", e => { e.preventDefault(); shoot(); });
  window.addEventListener("keydown", e => {
    const map = { ArrowUp:"up", ArrowDown:"down", ArrowLeft:"left", ArrowRight:"right", " ":"shoot" };
    if (map[e.key]) { e.preventDefault(); map[e.key] === "shoot" ? shoot() : sendDirection(map[e.key]); }
  });

  function roundedRect(x,y,w,h,r,fill,stroke) {
    ctx.beginPath(); ctx.roundRect(x,y,w,h,r);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 2; ctx.stroke(); }
  }
  function drawArena() {
    ctx.fillStyle = "#131f38"; ctx.fillRect(0,0,W,H);
    ctx.fillStyle = "#182743"; ctx.fillRect(25,35,W-50,H-70);
    ctx.strokeStyle = "#314667"; ctx.lineWidth = 38; ctx.lineCap = "round";
    for (let r=0;r<5;r++) { ctx.beginPath(); ctx.moveTo(X0,Y0+r*DY); ctx.lineTo(X0+6*DX,Y0+r*DY); ctx.stroke(); }
    for (let c=0;c<7;c++) { ctx.beginPath(); ctx.moveTo(X0+c*DX,Y0); ctx.lineTo(X0+c*DX,Y0+4*DY); ctx.stroke(); }
    ctx.strokeStyle = "#52698e"; ctx.lineWidth = 2; ctx.setLineDash([9,13]);
    for (let r=0;r<5;r++) { ctx.beginPath(); ctx.moveTo(X0,Y0+r*DY); ctx.lineTo(X0+6*DX,Y0+r*DY); ctx.stroke(); }
    for (let c=0;c<7;c++) { ctx.beginPath(); ctx.moveTo(X0+c*DX,Y0); ctx.lineTo(X0+c*DX,Y0+4*DY); ctx.stroke(); }
    ctx.setLineDash([]);
    for (let r=0;r<5;r++) for (let c=0;c<7;c++) {
      const x=X0+c*DX,y=Y0+r*DY;
      ctx.fillStyle="#647b9f"; ctx.beginPath(); ctx.arc(x,y,5,0,Math.PI*2); ctx.fill();
      ctx.fillStyle="#91a6c8"; ctx.beginPath(); ctx.arc(x,y,2,0,Math.PI*2); ctx.fill();
    }
    ctx.fillStyle="#8194b6"; ctx.font="800 11px system-ui"; ctx.textAlign="center";
    ctx.fillText("CIRCUIT DE KARTS", W/2, 55);
  }
  function drawBoosts(boosts) {
    const t = performance.now()/300;
    for (const b of boosts) {
      ctx.save(); ctx.translate(b.x,b.y); ctx.rotate(t);
      ctx.shadowColor="#7bffce"; ctx.shadowBlur=22;
      ctx.fillStyle="#7bffce"; ctx.beginPath();
      for(let i=0;i<8;i++){const a=i*Math.PI/4,r=i%2?8:15;ctx.lineTo(Math.cos(a)*r,Math.sin(a)*r);}
      ctx.closePath();ctx.fill();ctx.restore();
      ctx.fillStyle="#d8fff1";ctx.beginPath();ctx.arc(b.x,b.y,3,0,7);ctx.fill();
    }
  }
  function drawKart(p) {
    if (!p.alive) return;
    const a=angle[p.dir], danger=dangerIds.includes(p.id);
    ctx.save(); ctx.translate(p.x,p.y); ctx.rotate(a);
    if (p.boosted) { ctx.globalAlpha = .65 + Math.sin(performance.now()/55)*.3; }
    ctx.shadowColor=p.color; ctx.shadowBlur=13;
    roundedRect(-19,-14,38,28,9,p.color,"#ffffff88");
    ctx.shadowBlur=0;
    roundedRect(-8,-10,18,20,5,"#263650","#ffffff55");
    ctx.fillStyle="#eaf4ff"; ctx.beginPath(); ctx.moveTo(12,-7);ctx.lineTo(18,0);ctx.lineTo(12,7);ctx.fill();
    // Cible arrière, volontairement bien visible.
    ctx.fillStyle="#fff";ctx.beginPath();ctx.arc(-17,0,8,0,Math.PI*2);ctx.fill();
    ctx.fillStyle="#ff3158";ctx.beginPath();ctx.arc(-17,0,5,0,Math.PI*2);ctx.fill();
    ctx.restore();
    ctx.textAlign="center";ctx.font="900 10px system-ui";ctx.fillStyle="#fff";
    ctx.fillText(p.name,p.x,p.y-25);
    if (danger) {
      ctx.font="bold 24px system-ui";ctx.fillStyle="#ffcf4e";
      ctx.fillText("!",p.x,p.y-39);
    }
    if (p.id===myId) {
      ctx.strokeStyle="#fff";ctx.lineWidth=2;ctx.beginPath();ctx.arc(p.x,p.y,25,0,Math.PI*2);ctx.stroke();
    }
  }
  function drawProjectiles(projectiles) {
    for(const b of projectiles){
      ctx.shadowColor="#fff18b";ctx.shadowBlur=15;ctx.fillStyle="#fff6a6";
      ctx.beginPath();ctx.arc(b.x,b.y,6,0,Math.PI*2);ctx.fill();ctx.shadowBlur=0;
    }
  }
  function drawExplosions() {
    const now=performance.now();
    explosions=explosions.filter(e=>now-e.born<520);
    for(const e of explosions){
      const k=(now-e.born)/520;
      ctx.globalAlpha=1-k;ctx.strokeStyle="#ffd34e";ctx.lineWidth=5*(1-k)+1;
      ctx.beginPath();ctx.arc(e.x,e.y,8+k*45,0,Math.PI*2);ctx.stroke();
      ctx.fillStyle="#ff6474";ctx.beginPath();ctx.arc(e.x,e.y,12*(1-k),0,Math.PI*2);ctx.fill();
      ctx.globalAlpha=1;
    }
  }
  function render() {
    requestAnimationFrame(render);
    drawArena();
    if (latest) {
      drawBoosts(latest.boosts || []);
      drawProjectiles(latest.projectiles || []);
      latest.players.forEach(drawKart);
    }
    drawExplosions();
  }
  render();
})();