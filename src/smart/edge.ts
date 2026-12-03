// Work in oriented source pixels. The selected SAM 2.1 candidate is the raw 256² logit plane.
const grid = 256;
const radius = 8;
const bandWidth = 16;
const epsilon = 0.05 ** 2;
const tileSize = 64;
const beyondBand = bandWidth + 1;

function sampleAxis(length: number) {
  const lower = new Uint16Array(length), upper = new Uint16Array(length);
  const fraction = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const s = Math.max(0, Math.min(grid - 1, (i + 0.5) * grid / length - 0.5));
    lower[i] = Math.floor(s);
    upper[i] = Math.min(grid - 1, lower[i] + 1);
    fraction[i] = s - lower[i];
  }
  return { lower, upper, fraction };
}

/** Flood horizontal runs; only retain pixel indices while a component is small enough to flip. */
function cleanComponents(mask: Uint8Array, w: number, h: number, limit: number) {
  const small = new Int32Array(limit), stack: number[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] & 2) continue;
    const color = mask[start];
    let count = 0, touchesBorder = false;
    stack.push(start);
    while (stack.length) {
      const seed = stack.pop()!;
      if (mask[seed] !== color) continue;
      const row = seed - seed % w, end = row + w;
      let a = seed, b = seed;
      while (a > row && mask[a - 1] === color) a--;
      while (b + 1 < end && mask[b + 1] === color) b++;
      mask.fill(color | 2, a, b + 1);
      if (row === 0 || end === w*h || a === row || b === end-1) touchesBorder = true;
      if (count + b - a + 1 <= limit) for (let i = a; i <= b; i++) small[count + i-a] = i;
      count += b-a+1;
      // Match the vectorizer's four-connected foreground; diagonally open background is not a hole.
      const left = !color && a > row ? a-1 : a, right = !color && b+1 < end ? b+1 : b;
      for (let dy = -w; dy <= w; dy += 2*w) {
        if (row + dy < 0 || row + dy >= mask.length) continue;
        let i = left + dy;
        while (i <= right + dy) {
          if (mask[i] !== color) { i++; continue; }
          stack.push(i++);
          while (i <= right + dy && mask[i] === color) i++;
        }
      }
    }
    if (count <= limit && (color || !touchesBorder)) {
      // Bit 2 (value 4) pins the corrected probability inside a removed island or filled hole.
      for (let n = 0; n < count; n++) mask[small[n]] = 6 | (1-color);
    }
  }
}

/** Truncated four-neighbour distance. No photo luminance is touched away from active tiles. */
function boundaryBand(mask: Uint8Array, w: number, h: number) {
  const distance = new Uint8Array(mask.length);
  const columns = Math.ceil(w/tileSize);
  const tiles = new Uint8Array(columns*Math.ceil(h/tileSize));
  for (let y=0, i=0; y<h; y++) for (let x=0; x<w; x++,i++) {
    const v = mask[i] & 1;
    const transition = (x>0 && (mask[i-1]&1)!==v) || (x+1<w && (mask[i+1]&1)!==v) ||
      (y>0 && (mask[i-w]&1)!==v) || (y+1<h && (mask[i+w]&1)!==v);
    distance[i] = transition ? 0 : Math.min(beyondBand,
      x ? distance[i-1]+1 : beyondBand, y ? distance[i-w]+1 : beyondBand);
  }
  for (let y=h-1, i=w*h-1; y>=0; y--) for (let x=w-1; x>=0; x--,i--) {
    distance[i] = Math.min(distance[i], x+1<w ? distance[i+1]+1 : beyondBand,
      y+1<h ? distance[i+w]+1 : beyondBand);
    if (distance[i] <= bandWidth) tiles[Math.floor(y/tileSize)*columns + Math.floor(x/tileSize)] = 1;
  }
  return { distance, tiles, columns };
}

function integralSum(sat: Float64Array, tl: number, tr: number, bl: number, br: number) {
  return sat[br] - sat[bl] - sat[tr] + sat[tl];
}

/** He et al.'s grayscale guided filter. The two radius-r averages need a 2r halo at tile seams. */
export function refineOriginal(bitmap: ImageBitmap, logits: Float32Array) {
  const w=bitmap.width, h=bitmap.height;
  if (!w || !h || logits.length !== grid*grid || !logits.every(Number.isFinite)) throw Error('Invalid SAM mask');
  const xs=sampleAxis(w), ys=sampleAxis(h), mask=new Uint8Array(w*h);
  function logitAt(x: number, y: number) {
    const top=ys.lower[y]*grid, bottom=ys.upper[y]*grid, left=xs.lower[x], right=xs.upper[x];
    const a=logits[top+left], b=logits[bottom+left];
    const i=a+(logits[top+right]-a)*xs.fraction[x], j=b+(logits[bottom+right]-b)*xs.fraction[x];
    return i+(j-i)*ys.fraction[y];
  }
  let area=0;
  for (let y=0,i=0;y<h;y++) for (let x=0;x<w;x++,i++) {
    mask[i] = logitAt(x,y)>0 ? 1 : 0;
    area += mask[i];
  }
  const areaThreshold = Math.min(Math.max(0,area-1),256,Math.max(4,Math.round(area*0.00002)));
  if (area && area < mask.length) {
    cleanComponents(mask,w,h,areaThreshold);
    const {distance,tiles,columns}=boundaryBand(mask,w,h);
    const side=tileSize+4*radius;
    // Draw once into a software-backed surface. Repeated draws from a GPU-backed
    // large ImageBitmap can read the entire source texture back for every small tile.
    const canvas=new OffscreenCanvas(w,h);
    const context=canvas.getContext('2d',{willReadFrequently:true});
    if (!context) throw Error('Missing edge canvas');
    context.drawImage(bitmap,0,0);
    bitmap.close();
    const cap=(side+1)**2;
    const I=new Float32Array(side*side);
    // First-stage integrals (I, p, I², I*p), then integrals of regression coefficients a,b.
    const si=new Float64Array(cap), sp=new Float64Array(cap), sii=new Float64Array(cap), sip=new Float64Array(cap);
    const sa=new Float64Array(cap), sb=new Float64Array(cap);
    for (let tile=0;tile<tiles.length;tile++) {
      if (!tiles[tile]) continue;
      const x0=(tile%columns)*tileSize, y0=Math.floor(tile/columns)*tileSize;
      const x1=Math.min(w,x0+tileSize), y1=Math.min(h,y0+tileSize);
      const l=Math.max(0,x0-2*radius), t=Math.max(0,y0-2*radius);
      const tw=Math.min(w,x1+2*radius)-l, th=Math.min(h,y1+2*radius)-t, stride=tw+1;
      const raw=context.getImageData(l,t,tw,th).data;
      for (const sat of [si,sp,sii,sip,sa,sb]) sat.fill(0,0,stride);
      for (let y=0;y<th;y++) {
        let sumI=0, sumP=0, sumII=0, sumIP=0, j=(y+1)*stride;
        si[j]=sp[j]=sii[j]=sip[j]=0;
        for (let x=0;x<tw;x++) {
          const n=y*tw+x, k=n*4, source=(y+t)*w+l+x, bits=mask[source];
          const light=(.2126*raw[k]+.7152*raw[k+1]+.0722*raw[k+2])/255;
          const p=(bits&4) ? bits&1 : 1/(1+Math.exp(-logitAt(x+l,y+t)));
          I[n]=light;
          sumI+=light; sumII+=light*light; sumP+=p; sumIP+=light*p;
          j++;
          si[j]=si[j-stride]+sumI; sp[j]=sp[j-stride]+sumP;
          sii[j]=sii[j-stride]+sumII; sip[j]=sip[j-stride]+sumIP;
        }
      }
      const ax=Math.max(0,x0-l-radius), ay=Math.max(0,y0-t-radius);
      const bx=Math.min(tw,x1-l+radius), by=Math.min(th,y1-t+radius);
      // Coefficients only exist on this tile and the coefficient halo. Reset its SAT border.
      sa.fill(0,ay*stride+ax,ay*stride+bx+1);
      sb.fill(0,ay*stride+ax,ay*stride+bx+1);
      for (let y=ay;y<by;y++) {
        let sumA=0,sumB=0, j=(y+1)*stride+ax;
        sa[j]=sb[j]=0;
        const upper=Math.max(0,y-radius)*stride, lower=Math.min(th,y+radius+1)*stride;
        for (let x=ax;x<bx;x++) {
          const left=Math.max(0,x-radius),right=Math.min(tw,x+radius+1);
          const tl=upper+left,tr=upper+right,bl=lower+left,br=lower+right;
          const inv=stride/((lower-upper)*(right-left));
          const meanI=integralSum(si,tl,tr,bl,br)*inv, meanP=integralSum(sp,tl,tr,bl,br)*inv;
          const variance=Math.max(0,integralSum(sii,tl,tr,bl,br)*inv-meanI*meanI);
          const a=(integralSum(sip,tl,tr,bl,br)*inv-meanI*meanP)/(variance+epsilon);
          sumA+=a; sumB+=meanP-a*meanI;
          j++;
          sa[j]=sa[j-stride]+sumA; sb[j]=sb[j-stride]+sumB;
        }
      }
      for (let y=y0;y<y1;y++) {
        const upper=Math.max(0,y-t-radius)*stride, lower=Math.min(th,y-t+radius+1)*stride;
        for (let x=x0;x<x1;x++) {
          const index=y*w+x;
          if (distance[index]>bandWidth || (mask[index]&4)) continue;
          const left=Math.max(0,x-l-radius), right=Math.min(tw,x-l+radius+1);
          const tl=upper+left,tr=upper+right,bl=lower+left,br=lower+right;
          const scale=stride/((lower-upper)*(right-left));
          const q=(integralSum(sa,tl,tr,bl,br)*I[(y-t)*tw+x-l]+integralSum(sb,tl,tr,bl,br))*scale;
          // Keep bit 0 unchanged while adjacent tiles still need the input classification.
          if ((q>.5) !== !!(mask[index]&1)) mask[index] |= 8;
        }
      }
    }
    canvas.width=canvas.height=1;
  }
  for (let i=0;i<mask.length;i++) mask[i] = ((mask[i]&1) ^ ((mask[i]>>3)&1))*255;
  return {mask,width:w,height:h,areaThreshold};
}
