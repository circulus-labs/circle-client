#include "bindings/bindings.h"

#import <UIKit/UIKit.h>
#import <objc/message.h>
#import <objc/runtime.h>

// A circle://pair link that launches the app (scanned with the system camera while Circle was
// not running) comes in the scene connection options. tao, Tauri's windowing library, reads
// links only from scene:openURLContexts:, which iOS calls for a scene that is already
// connected, so a cold launch lost the link. Once tao's scene delegate has connected the scene,
// hand it the launch links through that same method, as if they had arrived while running.
static void forwardLaunchLinks(Class cls) {
	SEL connect = @selector(scene:willConnectToSession:options:);
	SEL openLinks = @selector(scene:openURLContexts:);
	Method method = cls ? class_getInstanceMethod(cls, connect) : NULL;
	if (!method || ![cls instancesRespondToSelector:openLinks]) return;
	typedef void (*ConnectFn)(id, SEL, UIScene *, UISceneSession *, UISceneConnectionOptions *);
	ConnectFn original = (ConnectFn)method_getImplementation(method);
	method_setImplementation(method, imp_implementationWithBlock(^(id delegate, UIScene *scene, UISceneSession *session, UISceneConnectionOptions *options) {
		original(delegate, connect, scene, session, options);
		NSSet<UIOpenURLContext *> *links = options.URLContexts;
		if (links.count == 0) return;
		dispatch_async(dispatch_get_main_queue(), ^{
			((void (*)(id, SEL, UIScene *, NSSet *))objc_msgSend)(delegate, openLinks, scene, links);
		});
	}));
}

// tao registers its scene delegate class inside start_app, before UIKit installs the app
// delegate and well before any scene connects: patch it then.
static void patchLaunchLinks(void) {
	SEL setter = @selector(setDelegate:);
	Method method = class_getInstanceMethod([UIApplication class], setter);
	if (!method) return;
	typedef void (*SetterFn)(id, SEL, id);
	SetterFn original = (SetterFn)method_getImplementation(method);
	method_setImplementation(method, imp_implementationWithBlock(^(UIApplication *app, id delegate) {
		static BOOL patched;
		if (!patched) {
			patched = YES;
			forwardLaunchLinks(NSClassFromString(@"TaoSceneDelegate"));
		}
		original(app, setter, delegate);
	}));
}

int main(int argc, char * argv[]) {
	patchLaunchLinks();
	ffi::start_app();
	return 0;
}
