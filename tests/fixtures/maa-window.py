"""Isolated Win32 receiver. Requires pywin32. Only operates on its own two windows."""
import ctypes, json, sys, threading, queue, time, uuid
import win32gui as w, win32api as a, win32con as c, win32event as we
ctypes.windll.user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
sys.stdout.reconfigure(encoding='utf-8')
events, commands = [], queue.Queue()
interrupt = None
restores = 0
title = 'Maa receiver ' + uuid.uuid4().hex[:12]
def proc(h,m,wp,lp):
    global interrupt, restores
    if m==c.WM_SIZE and wp==0:restores+=1
    if m == c.WM_COMMAND and lp and wp == 101:
        events.append(['button'])
        return 0
    if m == c.WM_MOUSEWHEEL:
        events.append(['wheel',ctypes.c_short(wp >> 16).value])
        return 0
    if m in (c.WM_LBUTTONDOWN,c.WM_LBUTTONUP) or (m==c.WM_MOUSEMOVE and wp&1):
        events.append([{513:'down',512:'move',514:'up'}[m],lp&65535,(lp>>16)&65535])
        if m==c.WM_LBUTTONDOWN and interrupt:
            stall=interrupt=='stall'
            interrupt=None
            print(json.dumps({'down':True}),flush=True)
            if stall:time.sleep(2.65)
        return 0
    if m==c.WM_MOUSEACTIVATE:return 3
    return w.DefWindowProc(h,m,wp,lp)
def register(name,callback,bg):
    cls=w.WNDCLASS()
    cls.lpszClassName=name+uuid.uuid4().hex
    cls.hInstance=a.GetModuleHandle(None)
    cls.lpfnWndProc=callback
    cls.hbrBackground=bg
    w.RegisterClass(cls)
    return cls
tc=register('MaaReceiver',proc,6)
cc=register('ReceiverShield',w.DefWindowProc,w.GetStockObject(4))
left,top,right,bottom=a.GetMonitorInfo(a.MonitorFromPoint((0,0)))['Work']
x,y=right-500,bottom-410
target=w.CreateWindowEx(0,tc.lpszClassName,title,c.WS_OVERLAPPEDWINDOW,x,y,455,365,0,0,tc.hInstance,None)
cover=w.CreateWindowEx(0x08000080,cc.lpszClassName,'Receiver shield',0x80000000,x-2,y-3,465,378,0,0,cc.hInstance,None)
def child(cls,text,left,top,width,height,idx,style):
    return w.CreateWindowEx(0,cls,text,0x50000000|style,left,top,width,height,target,idx,tc.hInstance,None)
button=child('Button','RUN',25,23,118,40,101,0)
edit=child('Edit','',20,85,345,74,102,0x00800004|0x0040)
password=child('Edit','',200,23,165,40,103,0x00800020)
# Change one visual nonce before every inspect. Neither the tool nor the UIA
# control list is given its value. The actual screenshot must show this frame.
marker=[]
def stripe_proc(h,m,wp,lp):
    if m in (c.WM_PAINT,0x317,0x318):
        if m==c.WM_PAINT:dc,ps=w.BeginPaint(h)
        else:dc=wp
        for i,bit in enumerate(marker):
            w.FillRect(dc,(0,16*i,32,16*(i+1)),w.GetStockObject(0 if bit else 4))
        if m==c.WM_PAINT:w.EndPaint(h,ps)
        return 0
    return w.DefWindowProc(h,m,wp,lp)
def next_marker():
    while True:
        value=[0,1]+[int(v) for v in format(uuid.uuid4().int&0xfff,'012b')]
        if marker!=value:break
    marker[:]=value
    w.InvalidateRect(stripe,None,True)
    w.UpdateWindow(stripe)
if '--markers' in sys.argv:
    mc=register('Stripe',stripe_proc,0)
    stripe=child(mc.lpszClassName,'',382,16,32,224,104,0)
    next_marker()
widgets='--widgets' in sys.argv
if widgets:
    ctypes.windll.comctl32.InitCommonControls()
    box=child('ListBox','',15,176,185,128,104,0x00a00100)
    for row in range(22):
        ctypes.windll.user32.SendMessageW(box,0x180,0,'Item '+str(row))
    slider=child('msctls_trackbar32','',224,165,52,150,105,0x12)
    w.SendMessage(slider,0x405,1,50)
    check=child('Button','Ready',287,174,115,30,106,3)
    combo=child('ComboBox','',287,218,115,100,107,3)
    for choice in ['Low','High','Auto']:
        ctypes.windll.user32.SendMessageW(combo,0x143,0,choice)
    w.SendMessage(combo,0x14e,0,0)
def positions():
    if not widgets:return {}
    rect=(ctypes.c_long*4)()
    ctypes.windll.user32.SendMessageW(slider,0x419,0,ctypes.byref(rect))
    x,y=w.ScreenToClient(target,w.ClientToScreen(slider,((rect[0]+rect[2])//2,(rect[1]+rect[3])//2)))
    return dict(top=w.SendMessage(box,0x18e,0,0),selected=w.SendMessage(box,0x188,0,0),
                checked=w.SendMessage(check,0xf0,0,0),choice=w.SendMessage(combo,0x147,0,0),
                popup=w.SendMessage(combo,0x157,0,0),
                pos=w.SendMessage(slider,0x400,0,0),thumb=[x,y])
w.SetWindowPos(cover,1,0,0,0,0,0x53)
w.SetWindowPos(target,1,0,0,0,0,0x53)
# WinEvent hooks catch transient foreground changes, even while pumping messages.
hook_type=ctypes.WINFUNCTYPE(None,ctypes.c_void_p,ctypes.c_ulong,ctypes.c_void_p,
    ctypes.c_long,ctypes.c_long,ctypes.c_ulong,ctypes.c_ulong)
@hook_type
def foreground_hook(_,event,hwnd,*args):
    global was_front
    if hwnd in (target,cover):was_front=True
ctypes.windll.user32.SetWinEventHook.restype=ctypes.c_void_p
hook=ctypes.windll.user32.SetWinEventHook(3,3,None,foreground_hook,0,0,0)
assert hook
def edit_value():
    # win32gui.GetWindowText truncates to 511 characters in some pywin32 builds.
    capacity=ctypes.windll.user32.GetWindowTextLengthW(edit)+1
    buf=ctypes.create_unicode_buffer(capacity)
    count=ctypes.windll.user32.GetWindowTextW(edit,buf,capacity)
    assert count==capacity-1
    return buf.value
def snapshot():
    order=[]
    w.EnumWindows(lambda h,_: order.append(h) or True,None)
    cr=w.GetWindowRect(cover)
    r=w.GetWindowRect(target)
    covered=not w.IsIconic(target) and order.index(cover)<order.index(target) and cr[0]<=r[0] and cr[1]<=r[1] and cr[2]>=r[2] and cr[3]>=r[3]
    return dict(title=title,hwnd=target,restores=restores,marker=marker,widgets=positions(),events=events,value=edit_value(),password=w.GetWindowText(password),
        minimized=bool(w.IsIconic(target)),enabled=bool(w.IsWindowEnabled(target)),covered=covered,foreground=was_front,style=w.GetWindowLong(target,-20),
        client=w.GetClientRect(target),normal=w.GetWindowPlacement(target)[4],)
def listen():
    for line in sys.stdin:commands.put(line.strip())
    commands.put('exit')
threading.Thread(target=listen,daemon=True).start()
was_front=False
commands.put('query')
try:
    while True:
        w.PumpWaitingMessages()
        if w.GetForegroundWindow() in (target,cover):was_front=True
        try:cmd=commands.get_nowait()
        except queue.Empty:
            # Wake for synchronous UIA and WM_PRINT messages as well as our own commands.
            we.MsgWaitForMultipleObjects((),False,8,c.QS_ALLINPUT)
            continue
        if cmd=='exit':break
        if cmd=='mark':next_marker()
        if cmd=='layered':
            w.ShowWindow(target,7)
            w.SetWindowLong(target,-20,w.GetWindowLong(target,-20)|c.WS_EX_LAYERED)
            w.SetLayeredWindowAttributes(target,0,180,2)
        if cmd=='minimize':
            w.SetWindowText(edit,'')
            events.clear()
            w.ShowWindow(target,7)
        if cmd=='reset':
            w.SetWindowText(edit,'')
            events.clear()
        if cmd in ('stall','interrupt'):interrupt=cmd
        if cmd=='rename':w.SetWindowText(target,title+' modified')
        print(json.dumps(snapshot()),flush=True)
finally:
    ctypes.windll.user32.UnhookWinEvent(ctypes.c_void_p(hook))
    w.DestroyWindow(target)
    w.DestroyWindow(cover)
