// Tabel desa -> kecamatan per kabupaten/kota, diunduh pengguna. Sumber: emsifa/api-wilayah-indonesia
(function(){
  const API = 'https://emsifa.github.io/api-wilayah-indonesia/api', KEY = 'wilayah_tabel_v1';
  const norm = s => String(s||'').toLowerCase().replace(/^(desa|kelurahan|kel\.)\s+/,'').replace(/[^a-z0-9]/g,'');
  const rapi = s => String(s||'').toLowerCase().replace(/\b[a-z]/g, c=>c.toUpperCase());
  let tabel = {}; try{ tabel = JSON.parse(localStorage.getItem(KEY)||'{}'); }catch(e){}
  // Pakai jalur native app bila ada (tidak terkena blokir WebView), cadangan fetch biasa
  const ambil = async u => {
    if(typeof _smartFetchJson === 'function') return _smartFetchJson(API+u, {timeoutMs:20000});
    const r = await fetch(API+u); if(!r.ok) throw Error('HTTP '+r.status); return r.json();
  };

  // "Japoh" -> "Japoh, Jenar". Nama dikembalikan apa adanya bila tidak ditemukan atau ganda.
  window.wilayahLabel = function(nama, kabHint){
    if(!nama) return nama;
    const kata = String(nama).split(',')[0].trim().split(/\s+/);
    let daftar = Object.values(tabel);
    if(kabHint){ const h = norm(kabHint); const cocok = daftar.filter(t=>norm(t.nama).includes(h)); if(cocok.length) daftar = cocok; }
    for(let n=kata.length; n>0; n--){                      // awalan terpanjang dulu ("Japoh Tangen" -> "Japoh")
      const desa = kata.slice(0,n).join(' '), k = norm(desa);
      const hasil = new Set();
      daftar.forEach(t=>{ if(k in t.desa) hasil.add(t.desa[k]); });
      if(hasil.size){ const kec = [...hasil][0]; return (hasil.size===1 && kec) ? desa+', '+kec : nama; }
    }
    return nama;
  };

  async function unduh(id, nama, lapor){
    const kec = await ambil('/districts/'+id+'.json'), desa = {};
    for(let i=0;i<kec.length;i++){
      lapor('Mengunduh '+(i+1)+'/'+kec.length+' kecamatan...');
      (await ambil('/villages/'+kec[i].id+'.json')).forEach(v=>{
        const k = norm(v.name), nk = rapi(kec[i].name);
        desa[k] = (k in desa && desa[k]!==nk) ? null : nk;  // null = nama desa ganda
      });
    }
    tabel[id] = {nama, desa};
    localStorage.setItem(KEY, JSON.stringify(tabel));
  }

  function pasang(){
    const acuan = document.querySelector('[onclick*="downloadOfflineLocationNames"]');
    if(!acuan) return;
    const box = document.createElement('div');
    box.style.cssText = 'margin:10px 0;padding:10px;border:1px solid #8884;border-radius:10px';
    const css = 'width:100%;box-sizing:border-box;padding:9px;margin-top:6px;border-radius:8px';
    box.innerHTML = '<b>Wilayah (desa &rarr; kecamatan)</b><select style="'+css+'"><option value="">Pilih provinsi</option></select><select style="'+css+'"><option value="">Pilih kabupaten/kota</option></select><button type="button" style="'+css+'">Unduh wilayah</button><div style="margin-top:6px;font-size:12px"></div>';
    acuan.insertAdjacentElement('afterend', box);
    const [prov, kab] = box.querySelectorAll('select'), btn = box.querySelector('button'), info = box.lastElementChild;
    const status = () => { info.textContent = 'Tersimpan: '+(Object.values(tabel).map(t=>rapi(t.nama)).join(', ')||'belum ada'); };
    const isi = (sel, data) => data.forEach(d=>sel.add(new Option(rapi(d.name), d.id)));
    // Daftar provinsi dimuat sejak awal, supaya sudah terisi saat dropdown dibuka
    let memuat = false;
    async function muatProvinsi(){
      if(memuat || prov.length > 1) return;
      memuat = true; info.textContent = 'Memuat daftar provinsi...';
      try{ isi(prov, await ambil('/provinces.json')); status(); }
      catch(e){ info.textContent = 'Gagal memuat provinsi: '+e.message+' (ketuk di sini untuk coba lagi)'; }
      memuat = false;
    }
    info.onclick = muatProvinsi;
    prov.onchange = async ()=>{ kab.length = 1; if(prov.value) try{ isi(kab, await ambil('/regencies/'+prov.value+'.json')); }catch(e){ info.textContent = 'Gagal memuat kabupaten: '+e.message; } };
    btn.onclick = async ()=>{
      if(!kab.value){ info.textContent = 'Pilih kabupaten/kota dulu.'; return; }
      btn.disabled = true;
      try{ await unduh(kab.value, kab.options[kab.selectedIndex].text, t=>info.textContent=t); status(); }
      catch(e){ info.textContent = 'Gagal: '+e.message; }
      btn.disabled = false;
    };
    status();
    muatProvinsi();
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', pasang); else pasang();
})();
