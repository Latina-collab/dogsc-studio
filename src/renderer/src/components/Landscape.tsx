/** Original vector landscape. No network assets or per-frame rendering. */
import { memo } from 'react'

function trees(x: number, y: number, width: number, slope: number, count: number, size: number) {
  let path = ''
  for (let i=0; i<count; i++) {
    const t=i/count, a=x+width*t, b=y+slope*t+Math.sin(i*1.7)*3
    const h=size*(.18+.82*(Math.sin(i*317.8)*.5+.5)**2)
    path+='M'+a+' '+(b-h)+'l'+(-h*.18)+' '+h+'h'+(h*.36)+'Z'
  }
  return path
}

export const Landscape = memo(function Landscape(){
  return <svg viewBox="0 0 1200 300" preserveAspectRatio="xMidYMid slice" aria-hidden className="lake">
    <defs>
      <linearGradient id="sky" x2="0" y2="1"><stop stopColor="#274965"/><stop offset=".37" stopColor="#74aab3"/><stop offset=".68" stopColor="#ffbe8b"/><stop offset="1" stopColor="#246678"/></linearGradient>
      <linearGradient id="shade"><stop stopColor="#10212d"/><stop offset=".18" stopColor="#102533" stopOpacity=".94"/><stop offset=".45" stopColor="#122d3b" stopOpacity=".55"/><stop offset=".68" stopColor="#0a2830" stopOpacity="0"/></linearGradient>
      <linearGradient id="water" x2=".1" y2="1"><stop stopColor="#ffcc95"/><stop offset=".25" stopColor="#74b3b4"/><stop offset=".75" stopColor="#2a697d"/><stop offset="1" stopColor="#11344b"/></linearGradient>
      <radialGradient id="haze"><stop stopColor="#ffa363" /><stop offset=".5" stopColor="#ffa870" stopOpacity=".53"/><stop offset="1" stopColor="#ff9570" stopOpacity="0"/></radialGradient>
      <linearGradient id="sun" x2="0" y2="1"><stop stopColor="#fffbd1"/><stop offset="1" stopColor="#ffc48d"/></linearGradient>
      <path id="pine" d="M0 0l-5 19 3-1-7 16 5-2-9 17 6-2-10 22 13-4-1 10h10L4 65l12 5-10-21 6 2-9-20 5 3-6-17 3 2Z"/>
      <path id="bird" d="M0 0q6-1 10 5Q12 0 21 -2Q13 2 10 8Q7 3 0 0"/>
    </defs>
    <rect width="1200" height="300" fill="url(#sky)"/>
    <ellipse cx="842" cy="148" rx="347" ry="206" fill="url(#haze)"/>
    <circle cx="843" cy="123" r="65" fill="url(#sun)"/>
    <g fill="#ffe1b6" opacity=".59">
      <path d="M472 77l100-6 42 1 61-4 40 2-57 3 12 3zM880 94l70-6 23 2 90-9-60 11zM641 111l126-6 47 3zM980 61l121-17 56 1zM570 47l56-6 18 2z"/>
      <path d="M858 135l80-9 87-1-96 6zM624 95l80-5 11 2zM704 135l83-5 41 3z"/>
    </g>
    <g fill="#193746"><use href="#bird" transform="translate(720 68) scale(.92)"/><use href="#bird" transform="translate(748 60) scale(.62)"/><use href="#bird" transform="translate(714 51) scale(.48)"/><use href="#bird" transform="translate(933 94) scale(.43)"/></g>
    <path fill="#a68079" d="M0 144L566 85 678 135 725 123 735 130 754 126 810 162 849 172 890 148 906 147 979 98 1040 134 1200 49V220H0Z"/>
    <path fill="#ffd39e" d="M914 145l65-47 27 17-22-5-4 9-6-8-13 16 3-13zM717 126l8-3 10 7 19-4 56 36-58-27-10 5-8-8z"/>
    <path fill="#55657a" d="M0 176L432 105 521 122 627 74 653 99 674 106 718 143 743 151 773 171 824 192H0ZM829 192l91-30 26-22 17-5 41-31 19-4 68-43 109 67v86z"/>
    <path fill="#f1b08d" d="M627 74l26 25 21 7 44 37-45-26-8 1-21-19 7 18-17-12 8 24-24-39-30 26 9-15-44 19zM938 153l66-49 19-4 68-43-19 23-24 13 7 3-38 20-4-6z"/>
    <path fill="#315268" d="M400 121l80-30 45 6 123 60 51 6 57 19 38 13H0V68ZM1200 86l-60 1-79 26-72 13-38 34-68 25-39 15h356z"/>
    <path fill="url(#water)" d="M0 193H1200V300H0Z"/>
    <g fill="#ffdb9e" opacity=".85">
      {Array.from({length:35},(_,i)=><rect key={i} x={838+Math.sin(i*13)*i*1.3-(i%7)*6} y={193+i*1.65} width={8+(i%7)*9} height={i%3===0?1.7:.8} rx="1"/>)}
    </g>
    <g fill="#bbede1" opacity=".52">{Array.from({length:58},(_,i)=><rect key={i} x={550+((i*197)%512)} y={197+((i*73)%90)} width={13+(i%8)*5} height=".74"/>)}</g>
    <g fill="#1b4858">
      <path d="M1200 93L954 185l-68 11 25 4 129-2 160-39zM0 130l595 24 144 31 65 14-227 6L0 167Z"/>
      <path d={trees(951,190,254,-91,180,20)+trees(550,153,201,39,146,18)}/>
    </g>
    <g fill="#103343">
      <path d="M0 48L452 99 680 209 779 221 480 242H0ZM1200 124l-236 79-56 14 148-1 144-39Z"/>
      <path d={trees(435,98,246,119,150,32)+trees(955,211,247,-88,174,34)}/>
    </g>
    <g fill="#0a2534">
      <path d="M0 42L426 114 637 244 727 263 776 300H0ZM1200 153l-104 47-39 23-29 7-29 23-65 14-66 33h332Z"/>
      <path d={trees(410,131,238,122,138,51)+trees(986,268,224,-102,128,49)}/>
      <use href="#pine" transform="translate(1125 103) scale(1.37)"/><use href="#pine" transform="translate(1102 151) scale(.96)"/>
      <g transform="translate(1041 145)">
        <path d="M0 91H-5L5 32H9ZM31 91h5L25 32h-4ZM-8 34v-4h48v4zM0 28V6h31v22ZM-8 7L15 -5 39 7zM14 -3v-17h1V0Z"/>
        <path stroke="#0a2534" strokeWidth="2.4" d="M4 37l22 23L0 82M25 37L2 60l29 22M-7 32V21h45v12M0 28h32"/>
        <path fill="#ffc57b" d="M2 10h7v8H2zM11 10h8v8h-8zM21 10h7v8h-7z"/>
        <circle cx="14.5" cy="-20" r="1.6" fill="#ffb678"/>
      </g>
    </g>
    <g fill="#081e2a"><use href="#pine" transform="translate(1180 29) scale(2.65)"/><use href="#pine" transform="translate(1154 88) scale(2.15)"/><use href="#pine" transform="translate(1010 205)"/><use href="#pine" transform="translate(980 231) scale(.8)"/><path d="M1200 140L1100 254 1020 259 950 300H1200Z"/></g>
    <rect width="1200" height="300" fill="url(#shade)"/>
  </svg>
})
