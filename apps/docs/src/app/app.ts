import { Component } from '@angular/core';
import { sqlResource } from 'ngx-duckkit';

@Component({
  selector: 'app-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  /**
   * Comes straight from libs/ngx-duckkit/src through the tsconfig path alias.
   * Add live examples here once sqlResource() is implemented.
   */
  protected readonly sqlResource = sqlResource;
}
