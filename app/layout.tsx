import type {Metadata} from 'next';
import './globals.css';
export const metadata:Metadata={title:'Oron — Your personal assistant',description:'Your private workspace for research, memory and reviewed tasks.',icons:{icon:'/favicon.svg'}};
export default function RootLayout({children}:{children:React.ReactNode}){return <html lang="en"><body>{children}</body></html>;}
